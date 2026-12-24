import { generateVAPIDKeys } from 'web-push';

// Makes the key pair notifications are signed with. Copy both lines into .env, or into the host's
// environment variables. The private key is a secret.
const { publicKey, privateKey } = generateVAPIDKeys();
console.log(`VAPID_PUBLIC_KEY=${publicKey}\nVAPID_PRIVATE_KEY=${privateKey}`);
