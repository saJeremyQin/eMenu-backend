import Restaurant from '/opt/nodejs/models/restaurant.js';
import User from '/opt/nodejs/models/user.js';
import { getRestaurantIdFromIdentity, requireRole, findUserForIdentity } from '../utils/auth.js';
import { getTableLimit } from '../config/constants.js';
import { mergePrinterSettings, withPrinterDefaults } from '../utils/printer.js';

// Shape a restaurant for GraphQL: id from _id, tableLimit derived from the plan
// (limits are not stored on the restaurant), and printer with its defaults filled in.
function toRestaurantResult(restaurant) {
  const result = restaurant.toObject();
  result.id = result._id.toString();
  result.tableLimit = getTableLimit(result.subscriptionPlan);
  result.printer = withPrinterDefaults(result.printer);
  return result;
}

// 查询：获取当前用户所属的餐厅信息
export async function getRestaurant(args, identity) {
  console.log('Executing getRestaurant...');
  const restaurantId = await getRestaurantIdFromIdentity(identity);
  try {
    const restaurant = await Restaurant.findById(restaurantId);
    if (!restaurant) {
      console.error(`Restaurant with id ${restaurantId} not found.`);
      return null;
    }
    return toRestaurantResult(restaurant);
  } catch (err) {
    console.error(`Error fetching restaurant ${restaurantId}:`, err);
    throw new Error(`Failed to fetch restaurant: ${err.message}`);
  }
}

// 创建餐厅 - 固定为 FREE 版本
export async function createRestaurant(args, identity) {
  console.log('Executing createRestaurant...');
  const cognitoId = identity.sub;
  const groups = identity.claims && identity.claims['cognito:groups'] ? identity.claims['cognito:groups'] : [];
  if (!groups.includes("boss")) {
    console.error('Auth Check (in createRestaurant): User not in "boss" group. Groups:', groups);
    throw new Error("Only boss users can create restaurants");
  }
  try {
    const existing = await Restaurant.findOne({ bossId: cognitoId });
    if (existing) {
      const existingObject = toRestaurantResult(existing);
      console.log('Returning existing restaurant:', JSON.stringify(existingObject, null, 2));
      return existingObject;
    }
  } catch (dbFindError) {
    console.error('Error checking for existing restaurant:', dbFindError);
    throw new Error(`Database query error: ${dbFindError.message}`);
  }
  // Make sure the boss has a user record, so the restaurant gets linked to it below.
  if (!(await findUserForIdentity(identity))) {
    throw new Error('User not found.');
  }
  const input = args?.input || args;
  console.log('Input for new restaurant:', JSON.stringify(input, null, 2));
  const name = (input.name || '').trim();
  if (!name || !input.address) {
    console.error('Validation Error: Missing required fields for restaurant creation.');
    throw new Error('Restaurant name and address are required.');
  }
  const restaurant = new Restaurant({
    name,
    logoUrl: input.logoUrl || input.image || null,
    address: input.address || null,
    phone: input.phone || null,
    bossId: cognitoId,
    subscriptionPlan: "FREE",
    subscriptionExpiry: null
  });
  try {
    const savedRestaurant = await restaurant.save();
    try {
      await User.findOneAndUpdate(
        { cognitoId: cognitoId },
        { $set: { restaurantId: savedRestaurant._id } },
        { new: true }
      );
      console.log('✅ Successfully updated user with restaurantId:', savedRestaurant._id);
    } catch (userUpdateError) {
      console.error('❌ Error updating user with restaurantId:', userUpdateError);
    }
    const resultObject = toRestaurantResult(savedRestaurant);
    console.log('Final object to be returned to AppSync:', JSON.stringify(resultObject, null, 2));
    return resultObject;
  } catch (saveError) {
    console.error('❌ Error saving restaurant to MongoDB:', saveError);
    if (saveError.code === 11000) {
      throw new Error("A restaurant with this name/bossId already exists.");
    }
    throw new Error(`Failed to save restaurant: ${saveError.message}`);
  }
}

// 更新餐厅基本信息
export async function updateRestaurantInfo(args, identity) {
  console.log('Executing updateRestaurantInfo...');
  console.log('Args:', JSON.stringify(args, null, 2));
  await requireRole(identity, ['boss']);
  try {
    const restaurantId = await getRestaurantIdFromIdentity(identity);
    console.log('Restaurant ID:', restaurantId);
    const input = args?.input || args;
    console.log('Input data:', JSON.stringify(input, null, 2));
    if (!restaurantId) {
      throw new Error('Restaurant not found for this user');
    }
    const updateData = {};
      if (input.name !== undefined) updateData.name = (input.name || '').trim();
  if (input.logoUrl !== undefined) updateData.logoUrl = input.logoUrl;
  else if (input.image !== undefined) updateData.logoUrl = input.image;
    if (input.address !== undefined) updateData.address = input.address;
    if (input.phone !== undefined) updateData.phone = input.phone;
    updateData.updatedAt = new Date();
    console.log('Update data:', JSON.stringify(updateData, null, 2));
    const updatedRestaurant = await Restaurant.findByIdAndUpdate(
      restaurantId,
      updateData,
      { new: true }
    );
    if (!updatedRestaurant) {
      throw new Error('Restaurant not found');
    }
    const resultObject = toRestaurantResult(updatedRestaurant);
    console.log('Restaurant info updated successfully:', JSON.stringify(resultObject, null, 2));
    return resultObject;
  } catch (error) {
    console.error('Error updating restaurant info:', error);
    console.error('Error stack:', error.stack);
    throw error;
  }
}

// Set the kitchen printer (owner only). Fields left out keep their value; see utils/printer.js.
export async function updatePrinterSettings(args, identity) {
  await requireRole(identity, ['boss']);
  const restaurantId = await getRestaurantIdFromIdentity(identity);
  if (!restaurantId) {
    throw new Error('Restaurant not found for this user');
  }
  const restaurant = await Restaurant.findById(restaurantId);
  if (!restaurant) {
    throw new Error('Restaurant not found');
  }
  const printer = mergePrinterSettings(restaurant.toObject().printer, args?.input || {});
  const updated = await Restaurant.findByIdAndUpdate(
    restaurantId,
    { $set: { printer } },
    { new: true }
  );
  console.log('Printer settings updated for restaurant:', restaurantId);
  return toRestaurantResult(updated);
}

// 更新餐厅订阅计划
export async function updateRestaurantSubscriptionPlan(args, identity) {
  console.log('Executing updateRestaurantSubscriptionPlan...');
  await requireRole(identity, ['boss']);
  const restaurantId = await getRestaurantIdFromIdentity(identity);
  const input = args?.input || args;
  if (!restaurantId) {
    throw new Error('Restaurant not found for this user');
  }
  // Clients may only switch to FREE. PRO is granted by the Stripe webhook after a
  // verified payment, never by a client-supplied plan or paymentTransactionId.
  if (input.subscriptionPlan !== 'FREE') {
    throw new Error('PERMISSION_DENIED: Upgrading to PRO requires a completed payment.');
  }
  try {
    const updatedRestaurant = await Restaurant.findByIdAndUpdate(
      restaurantId,
      {
        subscriptionPlan: 'FREE',
        subscriptionExpiry: null,
        updatedAt: new Date()
      },
      { new: true }
    );
    if (!updatedRestaurant) {
      throw new Error('Restaurant not found');
    }
    const resultObject = toRestaurantResult(updatedRestaurant);
    console.log('Restaurant subscription updated successfully:', JSON.stringify(resultObject, null, 2));
    return resultObject;
  } catch (error) {
    console.error('Error updating restaurant subscription plan:', error);
    throw error;
  }
}