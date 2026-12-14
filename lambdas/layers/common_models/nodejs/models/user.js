import mongoose from "mongoose";

const UserSchema = new mongoose.Schema({
  cognitoId: { 
    type: String,
    required: function() {
      return this.role !== 'waiter' || this.status === 'active';
    },
    default: null
  },
  email: { type: String, required: true },
  role: { type: String, enum: ['boss', 'waiter'], required: true },
  restaurantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Restaurant' },
  isDeleted: { type: Boolean, required: true },
  inviteToken: { type: String, default: null },
  status: { type: String, enum: ['PENDING', 'ACTIVE', 'DISABLED'] },
  // Waiter invites: when the current link was sent (it expires INVITE_TOKEN_TTL_HOURS later),
  // how many times it was resent, and when the waiter was removed from the restaurant.
  // A removed waiter keeps their record (isDeleted) as that restaurant's history; a new invite
  // creates a new record.
  inviteSentAt: { type: Date, default: null },
  inviteResendCount: { type: Number, default: 0 },
  removedAt: { type: Date, default: null },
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

const User = mongoose.models.User || mongoose.model('User', UserSchema);
export default User;