import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const distDir = path.resolve(rootDir, 'dist');

const STATIC_SPA_ROUTES = ['new-folder', 'view-folder', 'pay', 'pay/thanks', 'donate'];

function normalizeBasePath(rawBase) {
  const trimmed = String(rawBase || '').trim();
  if (!trimmed || trimmed === './' || trimmed === '.') return '';
  let normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  if (!normalized.endsWith('/')) normalized += '/';
  return normalized.replace(/\/+/g, '/');
}

function normalizePublicUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

async function runPostBuild() {
  console.log('Running GitHub Pages routing & static asset preparation...');

  if (!fs.existsSync(distDir)) {
    console.error('dist directory does not exist! Run vite build first.');
    process.exit(1);
  }

  const indexHtmlPath = path.join(distDir, 'index.html');
  if (!fs.existsSync(indexHtmlPath)) {
    console.error('dist/index.html not found!');
    process.exit(1);
  }

  let indexHtmlContent = fs.readFileSync(indexHtmlPath, 'utf-8');

  const siteBasePath = normalizeBasePath(process.env.SITE_BASE_PATH || '');
  if (siteBasePath) {
    indexHtmlContent = indexHtmlContent.replace(
      /<meta\s+name="app-base-path"\s+content="[^"]*"\s*\/?>/i,
      `<meta name="app-base-path" content="${siteBasePath}" />`
    );
  }

  const sitePublicUrl = normalizePublicUrl(process.env.SITE_PUBLIC_URL || '');
  if (sitePublicUrl) {
    indexHtmlContent = indexHtmlContent.replaceAll('https://funzytech.github.io/1-1/', sitePublicUrl);
  }

  fs.writeFileSync(indexHtmlPath, indexHtmlContent);

  // 1. Ensure .nojekyll in dist so GitHub Pages serves all assets cleanly
  fs.writeFileSync(path.join(distDir, '.nojekyll'), '');

  // 2. Write dist/404.html as a direct SPA copy of dist/index.html (no redirects or extra path segments)
  fs.writeFileSync(path.join(distDir, '404.html'), indexHtmlContent);

  // 3. Generate static route entry points inside dist/ only (keeps repository root clean)
  for (const route of STATIC_SPA_ROUTES) {
    const distRouteDir = path.join(distDir, route);
    fs.mkdirSync(distRouteDir, { recursive: true });
    fs.writeFileSync(path.join(distRouteDir, 'index.html'), indexHtmlContent);

    if (!route.includes('/')) {
      fs.writeFileSync(path.join(distDir, `${route}.html`), indexHtmlContent);
    }
  }

  console.log('GitHub Pages post-build preparation completed successfully:');
  console.log(`- Base path meta: ${siteBasePath || 'auto-detect at runtime'}`);
  console.log(`- Generated SPA 404.html and ${STATIC_SPA_ROUTES.length} static route entry points in dist/`);
}

runPostBuild().catch((err) => {
  console.error('Post-build error:', err);
  process.exit(1);
});
