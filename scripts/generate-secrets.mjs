// Prints fresh production secrets. Never commit the output.
import crypto from "node:crypto";
import * as webpush from "web-push";
const v = webpush.generateVAPIDKeys();
console.log(`DATA_ENCRYPTION_KEY=${crypto.randomBytes(32).toString("base64")}`);
console.log(`VAPID_PUBLIC_KEY=${v.publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${v.privateKey}`);
