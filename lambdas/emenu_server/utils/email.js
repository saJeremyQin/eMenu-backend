/**
 * Waiter invite emails, sent through Amazon SES from INVITE_FROM_EMAIL.
 */
import { SendEmailCommand } from "@aws-sdk/client-ses";
import { sesClient } from '../config/aws-clients.js';
import { INVITE_TOKEN_TTL_HOURS } from '../config/constants.js';

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

/**
 * Send a waiter invite. The email names the restaurant: an invite from an unknown sender
 * looks like spam, and spam complaints hurt the sending reputation of the whole account.
 * Doesn't log the link: it carries a working invite token.
 * @param {string} toEmail - recipient
 * @param {string} inviteLink - registration link with the invite token
 * @param {string} restaurantName - the inviting restaurant
 */
export async function sendInviteEmail(toEmail, inviteLink, restaurantName) {
  const restaurant = restaurantName || 'A restaurant';
  const days = Math.round(INVITE_TOKEN_TTL_HOURS / 24);

  const text = [
    `${restaurant} has invited you to join their team on eMenu.`,
    '',
    'Set your password here to start taking orders in the eMenu app:',
    inviteLink,
    '',
    `This link works for ${days} days. If you weren't expecting this email, you can ignore it.`
  ].join('\n');

  const html = `
    <p><strong>${escapeHtml(restaurant)}</strong> has invited you to join their team on eMenu.</p>
    <p>Set your password here to start taking orders in the eMenu app:</p>
    <p><a href="${escapeHtml(inviteLink)}">Accept the invitation</a></p>
    <p style="color:#666">This link works for ${days} days. If you weren't expecting this email, you can ignore it.</p>
  `;

  await sesClient.send(new SendEmailCommand({
    Source: process.env.INVITE_FROM_EMAIL, // set per environment by Terraform (var.invite_from_email)
    Destination: { ToAddresses: [toEmail] },
    Message: {
      Subject: { Data: `${restaurant} invited you to eMenu` },
      Body: {
        Text: { Data: text },
        Html: { Data: html }
      }
    }
  }));
}
