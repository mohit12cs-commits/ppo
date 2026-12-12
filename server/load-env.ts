import dotenv from 'dotenv';

dotenv.config({
  path: ['.env.local', '.env'],
  override: process.env.NODE_ENV !== 'production',
});
