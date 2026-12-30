import { resolve } from 'node:path';
import { normalizePath } from 'vite';
import upstream from './vite.config.mts';

export default (env) => {
  const config = upstream(env);
  config.build.rollupOptions.input = {
    app: normalizePath(resolve('index.html')),
    svg: normalizePath(resolve('desktop-svg.html')),
  };
  return config;
};
