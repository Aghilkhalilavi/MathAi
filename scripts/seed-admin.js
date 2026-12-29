// scripts/seed-admin.js
// Seed admin user if database is empty
// Usage: node scripts/create-admin.js "Name" "email@example.com" "password"
// Or set ADMIN_NAME, ADMIN_EMAIL, ADMIN_PASSWORD in .env

import bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';

// Read admin credentials from environment variables or process arguments
function getAdminCredentials() {
  // First check command line arguments
  const args = process.argv.slice(2);
  if (args.length >= 3) {
    return {
      name: args[0],
      email: args[1],
      password: args[2]
    };
  }
  
  // Then check environment variables
  if (process.env.ADMIN_NAME && process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    return {
      name: process.env.ADMIN_NAME,
      email: process.env.ADMIN_EMAIL,
      password: process.env.ADMIN_PASSWORD
    };
  }
  
  // Fallback to defaults (only in development)
  if (process.env.NODE_ENV === 'development') {
    console.warn('⚠️  Using default admin credentials in development mode. Set ADMIN_NAME, ADMIN_EMAIL, ADMIN_PASSWORD in .env for production.');
    return {
      name: 'Admin',
      email: 'admin@localhost',
      password: uuidv4().substring(0, 12) // Generate random password
    };
  }
  
  return null;
}

// Helper function to ensure admin has pro subscription
function _ensureSub(db, userId) {
  try {
    const now = new Date().toISOString();
    const subId = `sub-admin-${userId.substring(0,8)}`;
    db._getStatement(`INSERT OR REPLACE INTO subscriptions 
      (id, userId, plan, status, pdfEnabled, createdAt, updatedAt)
      VALUES (?,?,?,?,?,?,?)`
    ).run(subId, userId, 'pro', 'active', 1, now, now);
  } catch {}
}

export async function seedAdmin(db) {
  try {
    // Check if any admin already exists
    const adminCount = db._getStatement('SELECT COUNT(*) as count FROM users WHERE isAdmin = 1').get();
    if (adminCount.count > 0) {
      console.log('✅ Admin user already exists, skipping seed');
      return;
    }

    // Get admin credentials
    const credentials = getAdminCredentials();
    if (!credentials) {
      console.log('ℹ️  No admin credentials provided. Skipping admin seed.');
      console.log('   To create admin:');
      console.log('   1. Run: node scripts/create-admin.js "Name" "email@example.com" "password"');
      console.log('   2. Or set ADMIN_NAME, ADMIN_EMAIL, ADMIN_PASSWORD in .env');
      return;
    }

    // Disable FK checks for seeding
    try { db._getStatement('PRAGMA foreign_keys = OFF').run(); } catch {}

    const passwordHash = await bcrypt.hash(credentials.password, 12);
    const userId = uuidv4();
    const now = new Date().toISOString();

    // Insert user directly (most reliable)
    try {
      db._getStatement(`INSERT OR IGNORE INTO users 
        (id, email, name, passwordHash, status, isAdmin, createdAt, updatedAt)
        VALUES (?,?,?,?,?,?,?,?)`
      ).run(userId, credentials.email.toLowerCase(), credentials.name, passwordHash, 'active', 1, now, now);
    } catch {
      // Try alternative schema
      db._getStatement(`INSERT OR IGNORE INTO users 
        (id, email, name, passwordHash, status, isAdmin, createdAt, updatedAt)
        VALUES (?,?,?,?,?,?,?,?)`
      ).run(userId, credentials.email.toLowerCase(), credentials.name, passwordHash, 'active', 1, now, now);
    }

    // Insert pro subscription
    _ensureSub(db, userId);

    // Re-enable FK checks
    try { db._getStatement('PRAGMA foreign_keys = ON').run(); } catch {}

    console.log(`✅ Admin user seeded successfully!`);
    console.log(`   Name: ${credentials.name}`);
    console.log(`   Email: ${credentials.email}`);
    console.log(`   User ID: ${userId}`);
    if (process.env.NODE_ENV === 'development') {
      console.log(`   Password: ${credentials.password}`);
      console.log('');
      console.log('⚠️  Please change the password immediately after first login!');
    }
  } catch (err) {
    try { db._getStatement('PRAGMA foreign_keys = ON').run(); } catch {}
    console.warn('⚠️  Admin seed failed:', err.message);
  }
}
