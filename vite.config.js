import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    rollupOptions: {
      input: ['index.html', '281/index.html', '370/index.html', 'grapes/index.html'],
    },
  },
})
