import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const root = resolve(import.meta.dirname);

/**
 * The deliverable follows the house layout: index.html at the root, scripts in js/, styles in css/, media in
 * assets/ by type and text in locales/. The game bundle is a classic (non-module) script so the build also runs when
 * index.html is opened straight from disk; locales come from locales/locales.js for the same reason.
 */
function houseLayout(): Plugin {
  let out = join(root, 'dist');
  return {
    name: 'llr-house-layout',
    apply: 'build',
    enforce: 'post',
    // GSAP keeps a web address inside a console warning. It is never requested, but the offline rule says no
    // runtime file may name an outside host, so the bundle keeps the words and drops the address.
    renderChunk(code) {
      return code.includes('https://gsap.com') ? { code: code.replaceAll(' https://gsap.com', ''), map: null } : null;
    },
    transformIndexHtml(html) {
      return html
        .replace(/<script type="module" crossorigin src="\.\/(js\/[^"]+)"><\/script>/, '<script defer src="./$1"></script>')
        .replace(/ crossorigin/g, '');
    },
    configResolved(c) {
      out = resolve(c.root, c.build.outDir);
    },
    closeBundle() {
      // Runtime text and the shared i18n helper (classic scripts loaded before the bundle).
      mkdirSync(join(out, 'locales'), { recursive: true });
      for (const f of ['locales.json', 'locales.js', 'voice.js']) cpSync(join(root, 'locales', f), join(out, 'locales', f));
      cpSync(join(root, 'js', 'i18n.js'), join(out, 'js', 'i18n.js'));
      // The local launcher ships with the game, so the built folder plays on its own.
      mkdirSync(join(out, 'tools'), { recursive: true });
      for (const f of ['serve.py', 'start.command']) cpSync(join(root, 'tools', f), join(out, 'tools', f));
      // Crew sprite atlases as data URIs, loaded only when the game is opened from disk (file://).
      mkdirSync(join(out, 'js', 'data'), { recursive: true });
      cpSync(join(root, 'js', 'data', 'crew-sprites.js'), join(out, 'js', 'data', 'crew-sprites.js'));
      // Runtime media only (fonts, images, audio, voice-over). No sources, no previews.
      for (const dir of ['fonts', 'images', 'audio', 'VO']) {
        const src = join(root, 'assets', dir);
        if (!existsSync(src)) continue;
        cpSync(src, join(out, 'assets', dir), { recursive: true, filter: (p) => !p.endsWith('.gitkeep') && !p.endsWith('.DS_Store') });
      }
      // Remove empty folders left by the copy filter.
      for (const dir of ['audio', 'VO']) {
        const p = join(out, 'assets', dir);
        if (existsSync(p) && readdirSync(p, { recursive: true }).filter((x) => !String(x).endsWith('/')).length === 0) rmSync(p, { recursive: true });
      }
    },
  };
}

export default defineConfig({
  base: './',
  publicDir: false,
  server: { port: 5173, host: '127.0.0.1' },
  preview: { port: 4173, host: '127.0.0.1' },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2020',
    assetsInlineLimit: 0,
    modulePreload: false,
    cssCodeSplit: false,
    sourcemap: false,
    reportCompressedSize: true,
    chunkSizeWarningLimit: 1200,
    rolldownOptions: {
      input: { main: resolve(root, 'index.html') },
      output: {
        format: 'iife',
        entryFileNames: 'js/game.js',
        chunkFileNames: 'js/[name].js',
        assetFileNames: (info) => {
          const name = info.names?.[0] ?? '';
          if (name.endsWith('.css')) return 'css/game.css';
          if (/\.(woff2?|ttf|otf)$/.test(name)) return 'assets/fonts/[name][extname]';
          if (/\.(png|jpe?g|webp|svg|avif)$/.test(name)) return 'assets/images/[name][extname]';
          return 'assets/[name][extname]';
        },
      },
    },
  },
  plugins: [houseLayout()],
});
