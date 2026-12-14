/**
 * Waiter resolvers: list, invite, resend an invite, register through an invite link, remove.
 *
 * Rules:
 * - One email has one Cognito login and at most one live (not deleted) record: a waiter
 *   works for one restaurant at a time.
 * - Removing a waiter keeps their record (isDeleted, removedAt) as that restaurant's history
 *   and disables their Cognito login. Any restaurant can invite them again later, which
 *   creates a new record; the same restaurant must confirm it (confirmReinvite).
 * - An invite link works for INVITE_TOKEN_TTL_HOURS. Inviting a pending email again, or
 *   resending, issues a new link and the old one stops working.
 * - Invite emails are limited (cooldown, resends per invite, per restaurant per day) to
 *   protect the sending reputation of our SES account.
 *
 * Errors start with a code ("CODE: message") so the admin can react to them.
 */
import Restaurant from '/opt/nodejs/models/restaurant.js';
import User from '/opt/nodejs/models/user.js';
import { requireRole, getRestaurantIdFromIdentity } from '../utils/auth.js';
import { sendInviteEmail } from '../utils/email.js';
import { generateInviteToken, isInviteTokenExpired, inviteExpiresAt } from '../utils/token.js';
import {
  INVITE_TOKEN_TTL_HOURS,
  INVITE_RESEND_COOLDOWN_MINUTES,
  INVITE_MAX_RESENDS,
  INVITE_EMAILS_PER_RESTAURANT_PER_DAY
} from '../config/constants.js';
import { cognitoClient } from '../config/aws-clients.js';
import {
  AdminGetUserCommand,
  AdminCreateUserCommand,
  AdminSetUserPasswordCommand,
  AdminEnableUserCommand,
  AdminDisableUserCommand,
  AdminUserGlobalSignOutCommand
} from '@aws-sdk/client-cognito-identity-provider';

// Compare emails case-insensitively (older records may not be lower-cased).
const CASE_INSENSITIVE = { locale: 'en', strength: 2 };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const sameId = (a, b) => a != null && b != null && a.toString() === b.toString();
const toIso = (d) => (d ? new Date(d).toISOString() : null);

function normalizeEmail(raw) {
  const email = String(raw || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 254) {
    throw new Error('INVALID_EMAIL: Please enter a valid email address.');
  }
  return email;
}

// What the admin sees. Never includes the invite token.
function toWaiterView(w) {
  return {
    id: w._id.toString(),
    cognitoId: w.cognitoId,
    email: w.email,
    role: w.role,
    restaurantId: w.restaurantId ? w.restaurantId.toString() : null,
    isDeleted: w.isDeleted,
    inviteToken: null,
    status: w.status,
    inviteSentAt: toIso(w.inviteSentAt),
    inviteExpiresAt: toIso(inviteExpiresAt(w)),
    createdAt: toIso(w.createdAt),
    updatedAt: toIso(w.updatedAt),
  };
}

function inviteLinkFor(token) {
  // ADMIN_URL is set per environment by Terraform (var.admin_url).
  if (!process.env.ADMIN_URL) throw new Error('ADMIN_URL is not set in environment variables.');
  return `${process.env.ADMIN_URL}/waiter-register?token=${token}`;
}

/**
 * Count one invite email against the restaurant's daily limit, atomically.
 * Throws when the limit for today (UTC) is reached.
 */
async function reserveInviteEmail(restaurantId) {
  const today = new Date().toISOString().slice(0, 10);
  const sameDay = await Restaurant.findOneAndUpdate(
    { _id: restaurantId, inviteEmailsDay: today, inviteEmailsCount: { $lt: INVITE_EMAILS_PER_RESTAURANT_PER_DAY } },
    { $inc: { inviteEmailsCount: 1 } },
    { new: true }
  );
  if (sameDay) return;
  const newDay = await Restaurant.findOneAndUpdate(
    { _id: restaurantId, inviteEmailsDay: { $ne: today } },
    { $set: { inviteEmailsDay: today, inviteEmailsCount: 1 } },
    { new: true }
  );
  if (newDay) return;
  throw new Error(`INVITE_DAILY_LIMIT: You can send up to ${INVITE_EMAILS_PER_RESTAURANT_PER_DAY} invite emails a day. Please try again tomorrow.`);
}

async function sendOrExplain(email, token, restaurant) {
  try {
    await sendInviteEmail(email, inviteLinkFor(token), restaurant.name);
  } catch (err) {
    console.error('Invite email failed:', err?.name, err?.message);
    throw new Error("INVITE_EMAIL_FAILED: The invite was saved, but the email couldn't be sent. Please use Resend to try again.");
  }
}

/**
 * Send a new link for a pending invite, within the resend limits.
 */
async function resendInvite(waiter, restaurant) {
  const resends = waiter.inviteResendCount || 0;
  if (resends >= INVITE_MAX_RESENDS) {
    throw new Error(`INVITE_RESEND_LIMIT: This invite has already been sent ${resends + 1} times. Ask the waiter to check their spam folder, or delete the invite and send a new one tomorrow.`);
  }
  const lastSent = waiter.inviteSentAt || waiter.updatedAt || waiter.createdAt;
  const waitMs = lastSent
    ? new Date(lastSent).getTime() + INVITE_RESEND_COOLDOWN_MINUTES * 60 * 1000 - Date.now()
    : 0;
  if (waitMs > 0) {
    const minutes = Math.ceil(waitMs / 60000);
    throw new Error(`INVITE_RESEND_TOO_SOON: You can resend this invite in ${minutes} minute${minutes === 1 ? '' : 's'}.`);
  }

  await reserveInviteEmail(restaurant._id);
  waiter.inviteToken = generateInviteToken();
  waiter.inviteSentAt = new Date();
  waiter.inviteResendCount = resends + 1;
  await waiter.save();
  await sendOrExplain(waiter.email, waiter.inviteToken, restaurant);
  return toWaiterView(waiter);
}

// ====================================================================
// QUERIES
// ====================================================================

// The restaurant's current waiters (active and invited), newest first.
export async function listWaiters(args, identity) {
  await requireRole(identity, ['boss']);
  const restaurantId = await getRestaurantIdFromIdentity(identity);
  const restaurant = await Restaurant.findById(restaurantId).populate({
    path: 'waiters',
    match: { isDeleted: false },
    options: { sort: { createdAt: -1 } }
  });
  if (!restaurant) throw new Error('Restaurant not found');
  return (restaurant.waiters || []).map(toWaiterView);
}

// ====================================================================
// MUTATIONS
// ====================================================================

/**
 * Invite a waiter by email.
 * - Already pending here: works as a resend (same limits).
 * - Active anywhere, or a valid pending invite from another restaurant: refused, with a
 *   message that doesn't reveal which restaurant.
 * - Removed from this restaurant before: needs confirmReinvite.
 */
export async function inviteWaiter(args, identity) {
  await requireRole(identity, ['boss']);
  const restaurantId = await getRestaurantIdFromIdentity(identity);
  const restaurant = await Restaurant.findById(restaurantId);
  if (!restaurant) throw new Error('Restaurant not found for this boss');

  const email = normalizeEmail(args.email);
  const records = await User.find({ email }).collation(CASE_INSENSITIVE);
  const live = records.filter((u) => !u.isDeleted);

  // A boss, or a waiter who already works somewhere.
  const active = live.find((u) => u.role === 'boss' || u.status === 'ACTIVE');
  if (active) {
    if (active.role === 'waiter' && sameId(active.restaurantId, restaurantId)) {
      throw new Error('WAITER_ALREADY_ACTIVE: This waiter is already active in your restaurant.');
    }
    throw new Error("EMAIL_UNAVAILABLE: This email can't be invited right now.");
  }

  // Pending here: send a new link instead of a second invite.
  const pendingHere = live.find((u) => u.role === 'waiter' && u.status === 'PENDING' && sameId(u.restaurantId, restaurantId));
  if (pendingHere) return resendInvite(pendingHere, restaurant);

  // A valid invite from another restaurant: wait until it expires.
  const pendingElsewhere = live.find((u) => u.role === 'waiter' && u.status === 'PENDING' && !isInviteTokenExpired(u));
  if (pendingElsewhere) throw new Error("EMAIL_UNAVAILABLE: This email can't be invited right now.");

  // Removed from this restaurant before: the owner must confirm.
  const removedHere = records
    .filter((u) => u.isDeleted && u.role === 'waiter' && sameId(u.restaurantId, restaurantId))
    .sort((a, b) => new Date(b.removedAt || b.updatedAt) - new Date(a.removedAt || a.updatedAt))[0];
  if (removedHere && !args.confirmReinvite) {
    throw new Error(`WAITER_PREVIOUSLY_REMOVED: ${toIso(removedHere.removedAt || removedHere.updatedAt)}`);
  }

  await reserveInviteEmail(restaurant._id);
  const waiter = await new User({
    email,
    cognitoId: null,
    role: 'waiter',
    restaurantId: restaurant._id,
    isDeleted: false,
    status: 'PENDING',
    inviteToken: generateInviteToken(),
    inviteSentAt: new Date(),
    inviteResendCount: 0,
  }).save();

  await Restaurant.updateOne({ _id: restaurant._id }, { $addToSet: { waiters: waiter._id } });
  console.log('Waiter invited:', waiter._id.toString());

  await sendOrExplain(email, waiter.inviteToken, restaurant);
  return toWaiterView(waiter);
}

/**
 * Send a new invite link to a pending waiter of the caller's restaurant.
 */
export async function resendWaiterInvite(args, identity) {
  await requireRole(identity, ['boss']);
  const restaurantId = await getRestaurantIdFromIdentity(identity);
  const restaurant = await Restaurant.findById(restaurantId);
  if (!restaurant) throw new Error('Restaurant not found for this boss');

  const waiter = await User.findOne({ _id: args.id, restaurantId, role: 'waiter', isDeleted: false });
  if (!waiter) throw new Error('WAITER_NOT_FOUND: Waiter not found.');
  if (waiter.status !== 'PENDING') {
    throw new Error('WAITER_ALREADY_ACTIVE: This waiter has already accepted the invite.');
  }
  return resendInvite(waiter, restaurant);
}

/**
 * Register through an invite link (API key, no sign-in). Creates the Cognito login, or
 * re-enables the existing one for a waiter who worked somewhere before.
 */
export async function registerWaiter(args) {
  const { token, password } = args;
  if (!token || !password) throw new Error('Token and password are required.');

  const waiter = await User.findOne({ inviteToken: token, role: 'waiter', isDeleted: false });
  if (!waiter) {
    throw new Error('INVITE_TOKEN_INVALID_OR_USED: Invite link is invalid or already used. Please request a new invitation.');
  }
  if (waiter.status === 'ACTIVE') {
    throw new Error('WAITER_ALREADY_ACTIVE: This invitation has already been used. You can sign in directly.');
  }
  if (isInviteTokenExpired(waiter)) {
    throw new Error(`INVITE_TOKEN_EXPIRED: Invite link expired. Please request a new invitation (valid for ${INVITE_TOKEN_TTL_HOURS} hours).`);
  }

  // One restaurant at a time.
  const activeElsewhere = await User.findOne({
    email: waiter.email,
    isDeleted: false,
    _id: { $ne: waiter._id },
    $or: [{ role: 'boss' }, { status: 'ACTIVE' }]
  }).collation(CASE_INSENSITIVE);
  if (activeElsewhere) {
    throw new Error('EMAIL_UNAVAILABLE: This email is already in use on another eMenu account.');
  }

  const userPoolId = process.env.WAITER_USER_POOL_ID;
  if (!userPoolId) throw new Error('WAITER_USER_POOL_ID is not set in environment variables.');

  let cognitoId;
  try {
    let attributes;
    try {
      const existing = await cognitoClient.send(new AdminGetUserCommand({ UserPoolId: userPoolId, Username: waiter.email }));
      attributes = existing.UserAttributes;
      // A waiter removed from another restaurant has a disabled login: turn it back on.
      if (existing.Enabled === false) {
        await cognitoClient.send(new AdminEnableUserCommand({ UserPoolId: userPoolId, Username: waiter.email }));
      }
    } catch (e) {
      if (e?.name !== 'UserNotFoundException') throw e;
      const created = await cognitoClient.send(new AdminCreateUserCommand({
        UserPoolId: userPoolId,
        Username: waiter.email,
        UserAttributes: [
          { Name: 'email', Value: waiter.email },
          { Name: 'email_verified', Value: 'true' }
        ],
        MessageAction: 'SUPPRESS'
      }));
      attributes = created.User?.Attributes;
    }

    await cognitoClient.send(new AdminSetUserPasswordCommand({
      UserPoolId: userPoolId,
      Username: waiter.email,
      Password: password,
      Permanent: true
    }));

    cognitoId = attributes?.find((a) => a.Name === 'sub')?.Value || null;
    if (!cognitoId) throw new Error('Cognito user sub not found.');
  } catch (err) {
    console.error('Error creating or updating Cognito user:', err?.name, err?.message);
    if (err?.name === 'InvalidPasswordException') {
      throw new Error(`INVALID_PASSWORD: ${err.message}`);
    }
    throw new Error('Failed to register waiter in Cognito.');
  }

  waiter.cognitoId = cognitoId;
  waiter.status = 'ACTIVE';
  waiter.inviteToken = null;
  await waiter.save();
  await Restaurant.updateOne({ _id: waiter.restaurantId }, { $addToSet: { waiters: waiter._id } });
  console.log('Waiter registered and activated:', waiter._id.toString());

  // Cancel this person's other pending invites: they now work here.
  const others = await User.find({
    email: waiter.email,
    role: 'waiter',
    status: 'PENDING',
    isDeleted: false,
    _id: { $ne: waiter._id }
  }).collation(CASE_INSENSITIVE);
  if (others.length) {
    const ids = others.map((u) => u._id);
    await User.updateMany({ _id: { $in: ids } }, { $set: { isDeleted: true, inviteToken: null, removedAt: new Date() } });
    await Restaurant.updateMany({ waiters: { $in: ids } }, { $pull: { waiters: { $in: ids } } });
    console.log('Cancelled other pending invites:', ids.length);
  }

  return {
    id: waiter._id.toString(),
    cognitoId: waiter.cognitoId,
    email: waiter.email,
    role: waiter.role,
    status: waiter.status,
    createdAt: toIso(waiter.createdAt) || new Date().toISOString()
  };
}

/**
 * Remove a waiter from the caller's restaurant.
 * - Active: their Cognito login is disabled and signed out everywhere first.
 * - Pending: the invite link stops working.
 * The record is kept (isDeleted, removedAt) as the restaurant's history.
 */
export async function deleteWaiter(args, identity) {
  await requireRole(identity, ['boss']);
  const restaurantId = await getRestaurantIdFromIdentity(identity);

  const waiter = await User.findOne({ _id: args.id, restaurantId, role: 'waiter', isDeleted: false });
  if (!waiter) throw new Error('WAITER_NOT_FOUND: Waiter not found or already removed.');

  if (waiter.status === 'ACTIVE' && waiter.cognitoId) {
    const userPoolId = process.env.WAITER_USER_POOL_ID;
    if (!userPoolId) throw new Error('WAITER_USER_POOL_ID is not set in environment variables.');
    try {
      await cognitoClient.send(new AdminDisableUserCommand({ UserPoolId: userPoolId, Username: waiter.email }));
      await cognitoClient.send(new AdminUserGlobalSignOutCommand({ UserPoolId: userPoolId, Username: waiter.email }));
    } catch (err) {
      // No login to disable is fine; anything else must stop the removal, so it can be retried.
      if (err?.name !== 'UserNotFoundException') {
        console.error('Disabling the waiter login failed:', err?.name, err?.message);
        throw new Error("WAITER_REMOVE_FAILED: The waiter's sign-in couldn't be turned off. Please try again.");
      }
    }
  }

  waiter.isDeleted = true;
  waiter.inviteToken = null;
  waiter.removedAt = new Date();
  await waiter.save();
  await Restaurant.updateOne({ _id: restaurantId }, { $pull: { waiters: waiter._id } });
  console.log('Waiter removed:', waiter._id.toString());
  return true;
}
