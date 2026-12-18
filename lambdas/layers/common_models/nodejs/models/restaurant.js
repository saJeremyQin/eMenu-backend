import mongoose from "mongoose";

// subscriptionPlan values must match SUBSCRIPTION_LIMITS in emenu_server/config/constants.js.
// Plan limits are derived from subscriptionPlan there, not stored here. (Older documents
// may still hold dishTypeLimit/dishLimit/waiterLimit/tableLimit; they are ignored.)
const RestaurantSchema = new mongoose.Schema({
  bossId: { type: String, required: true }, // 改为 String 类型存储 cognitoId
  name: { type: String, required: true },
  logoUrl: String,
  address: String,
  phone: String,
  subscriptionPlan: { type: String, enum: ['FREE', 'PRO'], required: true, default: 'FREE' },
  subscriptionExpiry: String, // 可为 null
  waiters: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }], // User id数组
  // Daily cap on waiter invite emails (see INVITE_EMAILS_PER_RESTAURANT_PER_DAY): the UTC day
  // and how many invite emails were sent on it.
  inviteEmailsDay: { type: String, default: null },
  inviteEmailsCount: { type: Number, default: 0 },
  // Kitchen printer, set by the owner in the admin portal and read by every waiter's app,
  // which prints to it directly over the restaurant's Wi-Fi (the backend never connects to it).
  // Validation lives in emenu_server/utils/printer.js.
  printer: {
    host: { type: String, default: null }, // IPv4 address; null = no printer set
    port: { type: Number, default: 9100 }, // raw ESC/POS port
    paperWidth: { type: Number, enum: [58, 80], default: 80 } // mm
  }
}, { 
    timestamps: true,
    toJSON: {
    virtuals: true,                   // add virtual field（id）
    versionKey: false,                // 去掉 __v 字段
    transform: (_, ret) => {
        ret.id = ret._id.toString();  // 映射 _id -> id
        delete ret._id;               // 删除 _id，避免重复
    }
  } 
});

const Restaurant = mongoose.models.Restaurant || mongoose.model('Restaurant', RestaurantSchema);
export default Restaurant;