import { defineConfig } from 'vite';

export default defineConfig({
  // Относительные пути к assets: dist работает и в корне домена,
  // и в подпапке (GitHub Pages /project/, любой каталог на хостинге).
  base: './',
});
