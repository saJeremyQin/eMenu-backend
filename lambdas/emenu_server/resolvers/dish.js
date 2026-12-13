/**
 * Dish Resolvers
 * 菜品的 CRUD 操作和 Field Resolver
 */
import Dish from '/opt/nodejs/models/dish.js';
import DishType from '/opt/nodejs/models/dishType.js';
import mongoose from 'mongoose';
import { getRestaurantIdFromIdentity, requireBoss } from '../utils/auth.js';

// ====================================================================
// QUERY RESOLVERS
// ====================================================================

/**
 * 列出菜品
 * - 可选：通过 dishTypeId 过滤
 * - 按 dishTypeId + sortOrder 排序（同一分类内按顺序显示）
 * - 只显示未删除的菜品
 */
export async function listDishes(args, identity) {
  const restaurantId = await getRestaurantIdFromIdentity(identity);
  const { dishTypeId } = args;
  
  const filter = {
    restaurantId,
    isDeleted: false
  };
  
  // 如果提供了 dishTypeId，只查询该分类下的菜品
  // 只在明确传入 dishTypeId（非 undefined/null/空字符串）时才添加过滤
  if (dishTypeId !== undefined && dishTypeId !== null && dishTypeId !== '') {
    // 尝试把传入的 id 转成 ObjectId 以提升匹配准确性（兼容字符串或 ObjectId）
    try {
      filter.dishTypeId = mongoose.Types.ObjectId(dishTypeId);
    } catch (e) {
      // 如果不是合法的 ObjectId，就回退为原始值（Mongoose 会尝试匹配字符串）
      filter.dishTypeId = dishTypeId;
    }
  }

  // Debug: 输出传入参数与最终 filter，便于在 CloudWatch 中排查实际使用的查询条件
  try {
    console.log('listDishes called', {
      receivedDishTypeId: dishTypeId,
      restaurantId,
      filterPreview: filter
    });
  } catch (logErr) {
    // ignore logging errors
  }
  
  const dishes = await Dish.find(filter)
    .sort({ dishTypeId: 1, sortOrder: 1 });
  
  return dishes;
}

// ====================================================================
// MUTATION RESOLVERS
// ====================================================================

/**
 * 创建新菜品
 * - 仅 boss 可操作
 * - 检查订阅限制
 * - 验证 dishTypeId 存在且属于当前餐厅
 * - 自动设置 sortOrder（如果未提供）
 */
export async function createDish(args, identity) {
  await requireBoss(identity);
  const restaurantId = await getRestaurantIdFromIdentity(identity);
  
  // 支持两种调用形态：直接传入字段（legacy/tests）或传入 { input: { ... } }（GraphQL pattern）
  const input = args?.input || args;
  
  const { dishTypeId, name, price, description, imageUrl, image, sortOrder, isActive } = input;
  
  // Debug: log incoming ids used for lookup so we can inspect CloudWatch when this fails
  try {
    console.log('createDish: validating dishType', { dishTypeId, restaurantId });
  } catch (logErr) { /* ignore */ }

  // 验证 dishTypeId 存在且属于当前餐厅
  const dishType = await DishType.findOne({
    _id: dishTypeId,
    restaurantId,
    isDeleted: false
  });

  // Debug: log lookup result to help diagnose mismatches between DB and lambda environment
  try {
    console.log('createDish: dishType lookup result', { found: !!dishType, dishTypeId: dishType?._id, dishTypeRestaurantId: dishType?.restaurantId });
  } catch (logErr) { /* ignore */ }
  
  if (!dishType) {
    throw new Error('DishType not found or does not belong to your restaurant');
  }
  
  // 如果没有提供 sortOrder，在该分类下使用最大值 + 1
  let finalSortOrder = sortOrder;
  if (finalSortOrder === undefined || finalSortOrder === null) {
    const maxDish = await Dish.findOne({ 
      restaurantId, 
      dishTypeId,
      isDeleted: false 
    })
      .sort({ sortOrder: -1 })
      .limit(1);
    finalSortOrder = maxDish ? maxDish.sortOrder + 1 : 0;
  }
  
  const dish = new Dish({
    restaurantId,
    dishTypeId,
    name,
    price,
    description: description || '',
    imageUrl: imageUrl || image || '',
    sortOrder: finalSortOrder,
    isActive: isActive !== undefined ? isActive : true, // 默认上架（激活）
    isDeleted: false
  });
  
  await dish.save();
  return dish;
}

/**
 * 更新菜品
 * - 仅 boss 可操作
 * - Can change: dishTypeId, name, price, description, image, sortOrder
 * - Deleted dishes can't be updated
 * - A new dishTypeId must exist and belong to the caller's restaurant (same check as createDish);
 *   the dish then moves to the end of that type's list, unless sortOrder is given too
 */
export async function updateDish(args, identity) {
  await requireBoss(identity);
  const restaurantId = await getRestaurantIdFromIdentity(identity);
  
  // 支持 args.id 或 args.input 中的 id；并从 input 中读取可更新字段
  const id = args.id || (args.input && args.input.id);
  const input = args.input || args;
  const { dishTypeId, name, price, description, imageUrl, image, sortOrder } = input;
  
  const dish = await Dish.findOne({
    _id: id,
    restaurantId,
    isDeleted: false
  });
  
  if (!dish) {
    throw new Error('Dish not found or already deleted');
  }
  
  // Moving to another dish type: the admin's Edit form offers the type, which used to be ignored.
  if (dishTypeId !== undefined && dishTypeId !== null && String(dishTypeId) !== String(dish.dishTypeId)) {
    const dishType = await DishType.findOne({
      _id: dishTypeId,
      restaurantId,
      isDeleted: false
    });
    if (!dishType) {
      throw new Error('DishType not found or does not belong to your restaurant');
    }
    dish.dishTypeId = dishType._id;

    // Put it after the dishes already in the new type (an explicit sortOrder below still wins).
    const maxDish = await Dish.findOne({ restaurantId, dishTypeId: dishType._id, isDeleted: false })
      .sort({ sortOrder: -1 })
      .limit(1);
    dish.sortOrder = maxDish ? maxDish.sortOrder + 1 : 0;
  }

  // 更新允许的字段
  if (name !== undefined) dish.name = name;
  if (price !== undefined) dish.price = price;
  if (description !== undefined) dish.description = description;
  if (imageUrl !== undefined) dish.imageUrl = imageUrl;
  else if (image !== undefined) dish.imageUrl = image;
  if (sortOrder !== undefined && sortOrder !== null) dish.sortOrder = sortOrder;
  
  await dish.save();
  return dish;
}

/**
 * 删除菜品（软删除）
 * - 仅 boss 可操作
 * - 使用 softDelete() 方法：设置 isDeleted=true, isActive=false
 */
export async function deleteDish(args, identity) {
  await requireBoss(identity);
  const restaurantId = await getRestaurantIdFromIdentity(identity);
  
  const { id } = args;
  
  const dish = await Dish.findOne({
    _id: id,
    restaurantId,
    isDeleted: false
  });
  
  if (!dish) {
    throw new Error('Dish not found or already deleted');
  }
  
  // 使用模型的 softDelete 实例方法 —— softDelete 返回保存后的文档
  const deleted = await dish.softDelete();

  // GraphQL schema expects the resolver to return the Dish object
  return deleted;
}

/**
 * 更新菜品上架状态
 * - 仅 boss 可操作
 * - 快捷方式：切换 isActive 状态（上架/下架）
 */
export async function toggleDishStatus(args, identity) {
  await requireBoss(identity);
  const restaurantId = await getRestaurantIdFromIdentity(identity);
  
  const { id, isActive } = args;
  
  const dish = await Dish.findOne({
    _id: id,
    restaurantId,
    isDeleted: false
  });
  
  if (!dish) {
    throw new Error('Dish not found or already deleted');
  }
  
  dish.isActive = isActive;
  await dish.save();
  
  return dish;
}

// ====================================================================
// FIELD RESOLVERS
// ====================================================================

/**
 * Dish.dishType Field Resolver
 * - 从 dishTypeId 填充完整的 DishType 对象
 * - 验证 restaurantId 匹配，防止跨餐厅数据泄露
 * - 排除已删除的 DishType
 * - 如果找不到有效的 DishType，抛出错误（因为 schema 定义为非空）
 */
export async function resolveDishType(parent) {
  console.log('Resolver: resolveDishType start', {
    dishId: parent?._id?.toString?.() || parent?._id,
    dishTypeId: parent?.dishTypeId,
    restaurantId: parent?.restaurantId
  });
  // parent 是 Dish 对象，包含 dishTypeId 和 restaurantId
  const dishType = await DishType.findOne({
    _id: parent.dishTypeId,
    restaurantId: parent.restaurantId, // 必须属于同一餐厅
    isDeleted: false                   // 排除已软删除的分类
  });
  
  if (!dishType) {
    console.error(`CRITICAL: DishType not found for Dish ${parent._id}: dishTypeId=${parent.dishTypeId}, restaurantId=${parent.restaurantId}`);
    throw new Error(`Invalid dish category: Dish "${parent.name}" (${parent._id}) references a non-existent or deleted DishType. Please fix data inconsistency.`);
  }
  
  return dishType;
}
