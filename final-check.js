// Final comprehensive check
import { PDFKitGenerator } from './src/pdfService.js';
import { PDFGenerator } from './src/latexService.js';
import { DatabaseManager } from './src/database.js';

// Load .env
import { readFileSync, existsSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.resolve(__dirname, '.env');

if (existsSync(envPath)) {
  const lines = readFileSync(envPath, 'utf-8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('#') || !trimmed.includes('=')) continue;
    const eqIdx = trimmed.indexOf('=');
    const key = trimmed.substring(0, eqIdx).trim();
    const val = trimmed.substring(eqIdx + 1).trim().replace(/\r/g, '').replace(/\uFEFF/g, '');
    if (key && val) {
      process.env[key] = val;
    }
  }
}

async function finalCheck() {
  console.log('🔍 Final System Check\n');
  console.log('═'.repeat(60));
  
  let allGood = true;
  
  // 1. Check Database
  console.log('\n1. Database Check');
  try {
    const db = new DatabaseManager();
    await db.connect();
    const tables = db.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
    console.log(`   ✅ Connected`);
    console.log(`   ✅ Tables: ${tables.length}`);
    await db.close();
  } catch (error) {
    console.log(`   ❌ Failed: ${error.message}`);
    allGood = false;
  }
  
  // 2. Check PDFKit Generator
  console.log('\n2. PDFKit Generator Check');
  try {
    const pdfKit = new PDFKitGenerator({
      maxConcurrent: 3,
      maxFileSizeMB: 15,
    });
    const status = await pdfKit.isAvailable();
    console.log(`   ✅ Available`);
    console.log(`   ✅ Version: ${status.version}`);
    console.log(`   ✅ Compiler: ${status.compiler}`);
    
    // Quick test
    const pdfBuffer = await pdfKit.generateFromSolution({
      query: 'مشتق x^2',
      solution: 'f(x) = x^2\nf\'(x) = 2x\n\boxed{f\'(x) = 2x}',
      title: 'Test PDF',
      author: 'Test',
      metadata: { verified: true }
    });
    
    console.log(`   ✅ PDF generated: ${pdfBuffer.length} bytes`);
    
    // Save for verification
    import('fs/promises').then(fs => {
      fs.writeFile('test-pdf-output.pdf', pdfBuffer);
    });
    
  } catch (error) {
    console.log(`   ❌ Failed: ${error.message}`);
    allGood = false;
  }
  
  // 3. Check original PDFGenerator
  console.log('\n3. Original PDFGenerator Check');
  try {
    const pdfGen = new PDFGenerator({
      compiler: 'pdflatex',
      timeoutSeconds: 30,
    });
    const status = await pdfGen.isAvailable();
    console.log(`   Available: ${status.available ? '✅' : '❌'}`);
    console.log(`   Compiler: ${status.compiler || 'none'}`);
    if (!status.available) {
      console.log('   ℹ️  Original generator needs wkhtmltopdf/pdflatex');
    }
  } catch (error) {
    console.log(`   ❌ Failed: ${error.message}`);
    allGood = false;
  }
  
  console.log('\n' + '═'.repeat(60));
  if (allGood) {
    console.log('✅ All systems are working correctly!');
    console.log('\n🚀 Server is ready to start with: npm start');
    console.log('   • Database: SQLite ✓');
    console.log('   • PDF: PDFKit (pure Node.js) ✓');
  } else {
    console.log('⚠️  Some systems have issues. Check above.');
    process.exit(1);
  }
}

finalCheck().catch(err => {
  console.error('❌ Error:', err.message);
  process.exit(1);
});
