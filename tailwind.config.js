/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        paper: {
          canvas: '#FAF9F6',
          sidebar: '#F2F0EA',
          elevated: '#FFFFFF',
          border: '#E4E1D8',
          ink: '#1C1B18',
          muted: '#6E6B63',
        },
        matte: {
          canvas: '#141416',
          sidebar: '#1C1C1F',
          elevated: '#232327',
          border: '#2E2E33',
          ink: '#E6E4DD',
          muted: '#949188',
        },
        canon: {
          amber: '#D97706',
          crimson: '#DC2626',
          sage: '#15803D',
        },
      },
      fontFamily: {
        serif: ['Newsreader', 'Literata', 'Charter', 'Georgia', 'serif'],
        sans: ['Inter', 'Geist', '-apple-system', 'BlinkMacSystemFont', 'sans-serif'],
        mono: ['JetBrains Mono', 'Fira Code', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
    },
  },
  plugins: [],
};
