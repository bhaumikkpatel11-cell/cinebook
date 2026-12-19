import { generateEs256KeyEnv } from '../lib/jwt.js';

const keys = await generateEs256KeyEnv();
console.log(`JWT_PRIVATE_KEY=${keys.JWT_PRIVATE_KEY}`);
console.log(`JWT_PUBLIC_KEY=${keys.JWT_PUBLIC_KEY}`);
console.log(`JWT_KEY_ID=${keys.JWT_KEY_ID}`);
