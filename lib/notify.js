// What a system notification says, and whether this device wants them (localStorage `homebot-notify`).
export const headline = (n) => `${n.kind === 'blocked' ? 'Needs you' : 'Done'}: ${n.label || n.session}`;

// in the Android app they are on unless turned off; a browser has to opt in
export const notifyOn = ({ inApp, stored }) => (inApp ? stored !== 'off' : stored === 'on');
