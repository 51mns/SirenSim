import { defineConfig } from 'vite';
// GitHub Pages のサブパス（/SirenSim/）でも動くよう相対パスで出力する
export default defineConfig({ base: './', build: { target: 'es2020', chunkSizeWarningLimit: 1200 } });
