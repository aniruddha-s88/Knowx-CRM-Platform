/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        display: ['Bricolage Grotesque', 'Georgia', 'serif'],
        sans: ['Instrument Sans', 'system-ui', 'sans-serif'],
      },
      colors: {
        ink: '#10172b',
        pane: '#ffffff',
        line: '#e6eaf2',
        mute: '#718096',
        wa: '#18a567',
        em: '#f2a93b',
        web: '#6558f5',
      },
      boxShadow: {
        card: '0 4px 18px rgba(20, 32, 58, 0.045)',
      },
    },
  },
  plugins: [],
};
