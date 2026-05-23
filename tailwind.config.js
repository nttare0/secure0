/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'Consolas', 'monospace'],
      },
      colors: {
        bg0: '#050505', bg1: '#0d0d0d', bg2: '#161616', bg3: '#1f1f1f',
        border1: '#1e1e1e', border2: '#2a2a2a', border3: '#3a3a3a', border4: '#555',
        text1: '#f1f1f1', text2: '#a1a1a1', text3: '#666', text4: '#444',
        danger: { bg: '#351c1c', text: '#f7768e', border: '#5c2929' },
        info: { bg: '#1a2332', text: '#7aa2f7' },
        success: '#4cc355',
        warn: '#e0af68',
      },
    },
  },
  plugins: [],
};
