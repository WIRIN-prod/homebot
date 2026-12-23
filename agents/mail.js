// Mail through the SMTP server named in .env. Without one there is no mailer, and links are passed on by hand.
import nodemailer from 'nodemailer';

export function createMail({ url, from } = {}) {
  if (!url) return null;
  const at = new URL(url);
  // a link in a mail opens an account: never sent in the clear, except to this machine. ?requireTLS=false in the address says otherwise.
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(at.hostname);
  const transport = nodemailer.createTransport({ url, requireTLS: !local, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 });
  const sender = from || decodeURIComponent(at.username);
  // the address as an object, so it is one recipient whatever it contains
  return ({ to, subject, text }) => transport.sendMail({ from: sender, to: { name: '', address: to }, subject, text });
}

// where links point: the configured address (the first of HOMEBOT_SITES), never anything a request says
export function siteAddress(value) {
  const first = String(value || 'https://homebot.local:18443').split(',')[0].trim();
  return new URL(first.includes('://') ? first : `https://${first}`).origin;
}
