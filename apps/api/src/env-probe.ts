import { env } from './env.js';

console.log(
  `ENV_OK nodeEnv=${env.NODE_ENV} google=${Boolean(
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REDIRECT_URI,
  )} trustProxy=${env.TRUST_PROXY}`,
);
