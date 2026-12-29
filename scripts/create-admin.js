#!/usr/bin/env node
// scripts/create-admin.js
// اجرا: node scripts/create-admin.js
// ساخت اولین ادمین سیستم

import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { DatabaseManager } from '../src/database.js';
import { v4 as uuidv4 } from 'uuid';
import { readFileSync, existsSync } from 'fs';
import { resolve } from 'path';

// Load .env file explicitly for better reliability
const envPath = resolve(process.cwd(), '.env');
if (existsSync(envPath)) {
  const envLines = readFileSync(envPath, 'utf-8').split('\n');
  for (const line of envLines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('#') || !trimmed.includes('=')) continue;
    const eqIdx = trimmed.indexOf('=');
    const key = trimmed.substring(0, eqIdx).trim();
    const val = trimmed.substring(eqIdx + 1).trim().replace(/\r/g, '').replace(/\uFEFF/g, '');
    if (key && val && !process.env[key]) {
      process.env[key] = val;
    }
  }
}

const args = process.argv.slice(2);
if (args.length < 3) {
  console.log('\nUsage: node scripts/create-admin.js <name> <email> <password>\n');
  console.log('Example: node scripts/create-admin.js "ادمین" admin@example.com mypassword123\n');
  console.log('Alternative: Set ADMIN_NAME, ADMIN_EMAIL, ADMIN_PASSWORD in .env and run without arguments\n');
  process.exit(1);
}

const [name, email, password] = args;

// Password strength validation
if (password.length < 8) {
  console.error('❌ Password must be at least 8 characters long');
  process.exit(1);
}

if (!password.match(/[A-Z]/) || !password.match(/[a-z]/) || !password.match(/[0-9]/)) {
  console.error('❌ Password must contain at least one uppercase letter, one lowercase letter, and one number');
  process.exit(1);
}

const db = new DatabaseManager();
await db.connect();

const existing = await db.getUserByEmail(email);
if (existing) {
  if (!existing.isAdmin) {
    await db.updateUser(existing.id, { isAdmin: true });
    console.log(`✅ User ${email} promoted to admin`);
  } else {
    console.log(`ℹ️  User ${email} is already an admin`);
  }
  await db.close();
  process.exit(0);
}

const passwordHash = await bcrypt.hash(password, 12);
const now = new Date().toISOString();
const userId = uuidv4();

try {
  // Check if user already exists
  const existing = await db.getUserByEmail(email);
  if (existing) {
    if (!existing.isAdmin) {
      await db.updateUser(existing.id, { 
        isAdmin: true, 
        passwordHash: await bcrypt.hash(password, 12),
        updatedAt: now 
      });
      console.log(`✅ User ${email} updated and promoted to admin`);
    } else {
      console.log(`ℹ️  User ${email} is already an admin`);
    }
    await db.close();
    process.exit(0);
  }

  // Create new admin user
  await db.createUser({ 
    id: userId, 
    email: email.toLowerCase(), 
    name, 
    passwordHash, 
    isAdmin: true,
    status: 'active',
    createdAt: now,
    updatedAt: now
  });

  // Create pro subscription for admin
  await db.upsertSubscription({ 
    userId, 
    plan: 'pro',
    isActive: true,
    pdfEnabled: true,
    expiresAt: null, // Never expires
    createdAt: now,
    updatedAt: now
  });

  console.log(`\n✅ Admin created successfully!`);
  console.log(`   Name  : ${name}`);
  console.log(`   Email : ${email}`);
  console.log(`   User ID: ${userId}`);
  console.log(`   Plan  : Pro (unlimited)\n`);
  console.log('⚠️  Please store these credentials securely!');
  console.log('   The password cannot be recovered if lost.\n');

} catch (error) {
  console.error('❌ Error creating admin:', error.message);
  console.error('Stack:', error.stack);
  await db.close();
  process.exit(1);
}
