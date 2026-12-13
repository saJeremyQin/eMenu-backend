import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { CognitoJwtVerifier } from 'aws-jwt-verify';
import { randomUUID } from 'crypto';
import { buildS3AndProcessedKeys } from './image_uploader/index.js';

const s3Client = new S3Client({ region: process.env.AWS_REGION || "ap-southeast-2" });

// Verifies signature, expiry, issuer (our user pool) and audience (our app clients).
// JWKS keys are fetched once and cached for the lifetime of the Lambda container.
const idTokenVerifier = CognitoJwtVerifier.create({
  userPoolId: process.env.COGNITO_USER_POOL_ID,
  tokenUse: 'id',
  clientId: (process.env.COGNITO_CLIENT_IDS || '').split(',').filter(Boolean),
});

export const handler = async (event) => {
  // Don't log the event: its body carries the user's ID token.
  console.log('Received presign request:', event.requestContext?.http?.method || event.httpMethod);

  // 处理 OPTIONS 预检请求
  if (event.requestContext?.http?.method === 'OPTIONS' || event.httpMethod === 'OPTIONS') {
    return {
      statusCode: 200,
      body: ''
    };
  }

  // 处理不同的事件格式（Lambda URL vs API Gateway）
  let body;
  if (event.body) {
    body = typeof event.body === 'string' ? JSON.parse(event.body) : event.body;
  } else {
    body = event;
  }

  try {
    // 解析请求
    const { 
      authToken, 
      fileName, 
      contentType = 'image/jpeg',
      imageType = 'restaurant-logo' // 'restaurant-logo' | 'dish-image'
    } = body;

    // 限制可接受的图片 MIME 类型（与后端处理能力保持一致）
    // Types the image processor (Jimp 0.22) can read, and the raw file extension for each.
    // The extension comes from the type, not the user's file name: S3's trigger filters on
    // lower-case suffixes, so "IMG_1234.JPG" or "photo.webp" would never be processed.
    // WebP is not here: Jimp 0.22 can't read it, so the admin converts WebP to JPEG before upload.
    const extensionByType = {
      'image/jpeg': 'jpg',
      'image/jpg': 'jpg',
      'image/png': 'png',
      'image/gif': 'gif'
    };

    // 如果提交了不在白名单中的类型（例如 image/avif），直接拒绝请求并让客户端处理或转换后重试
    const normalizedContentType = (contentType || '').toLowerCase();
    if (!extensionByType[normalizedContentType]) {
      console.log(`Rejecting unsupported content type for presign: ${normalizedContentType}`);
      return {
        statusCode: 400,
        body: JSON.stringify({
          error: 'Unsupported image type',
          message: `${normalizedContentType || 'This file type'} is not supported. Please upload a JPG, PNG or GIF image.`
        })
      };
    }

    // 验证必需参数
    if (!authToken || !fileName) {
      console.log('Missing parameters:', { authToken: !!authToken, fileName: !!fileName });
      return {
        statusCode: 400,
        body: JSON.stringify({
          error: 'Missing authToken or fileName'
        })
      };
    }

    // 验证 Cognito ID token 签名，再信任其中的 sub
    let verifiedToken;
    try {
      verifiedToken = await idTokenVerifier.verify(authToken);
    } catch (err) {
      console.log('Token verification failed:', err.name);
      return {
        statusCode: 401,
        body: JSON.stringify({
          error: 'Invalid or missing authentication token'
        })
      };
    }

    const userSub = verifiedToken.sub;
    console.log(`Generating presigned URL for user: ${userSub}`);

    // 生成唯一文件名
    const fileId = randomUUID();
    const uniqueFileName = `${fileId}.${extensionByType[normalizedContentType]}`;

    // 使用共享 helper 构建 s3Key / expectedProcessedKey（支持不同 imageType）
    const { s3Key, expectedProcessedKey } = buildS3AndProcessedKeys({
      imageType,
      userSub,
      uniqueFileName,
      fileId
    });

    // 支持多个 bucket：默认使用 RESTAURANT bucket，但如果是 dish-image 则使用 DISH bucket（可通过环境变量配置）
    const RESTAURANT_BUCKET = process.env.S3_RESTAURANT_LOGO_BUCKET;
    const DISH_BUCKET = process.env.S3_DISH_IMAGES_BUCKET || RESTAURANT_BUCKET;
    const targetBucket = imageType === 'dish-image' ? DISH_BUCKET : RESTAURANT_BUCKET;

    // 创建预签名 URL 的参数，使用 targetBucket
    const putObjectParams = {
      Bucket: targetBucket,
      Key: s3Key,
      ContentType: contentType,
      Metadata: {
        'user-sub': userSub,
        'original-filename': fileName,
        'upload-timestamp': new Date().toISOString(),
        'image-type': imageType
      }
    };

    // 生成预签名 URL（5分钟过期）
    const command = new PutObjectCommand(putObjectParams);
    const presignedUrl = await getSignedUrl(s3Client, command, { 
      expiresIn: 300 // 5分钟
    });

    console.log(`Generated presigned URL for key: ${s3Key} in bucket: ${putObjectParams.Bucket}`);

    return {
      statusCode: 200,
      body: JSON.stringify({
        presignedUrl,
        s3Key,
        s3Bucket: putObjectParams.Bucket,
        expiresIn: 300,
        expectedProcessedKey
      })
    };

  } catch (error) {
    console.error('Error generating presigned URL:', error);
    
    return {
      statusCode: 500,
      body: JSON.stringify({
        error: 'Internal server error'
      })
    };
  }
};
