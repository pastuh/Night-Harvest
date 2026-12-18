import { createHash } from 'crypto'
import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { rendererContentSecurityPolicy } from './src/shared/content-security-policy'

/**
 * The CSP meta tag as the first element of <head>. Runs last, so the hashes cover exactly the
 * inline scripts that are served (the React Refresh preamble in dev; none in a build).
 */
function contentSecurityPolicy(): Plugin {
  return {
    name: 'night-harvest-csp',
    transformIndexHtml: {
      order: 'post',
      handler: (html, ctx) => {
        const hashes = [...html.matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)]
          .map((match) => `sha256-${createHash('sha256').update(match[1]).digest('base64')}`)
        const policy = rendererContentSecurityPolicy(ctx.server ? 'development' : 'production', hashes)
        if (!/<head>/i.test(html)) throw new Error('index.html has no <head> for the CSP meta tag')
        return html.replace(/<head>/i, `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`)
      }
    }
  }
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts')
        }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts')
        }
      }
    }
  },
  renderer: {
    resolve: {
      alias: {
        '@renderer': resolve(__dirname, 'src/renderer/src')
      }
    },
    plugins: [contentSecurityPolicy(), react()]
  }
})
