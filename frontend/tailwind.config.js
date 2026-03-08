/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        calm: {
          50: '#dfe9ff',
          100: '#c3d5ff',
          200: '#9dbaff',
          500: '#2f59c9',
          600: '#2449ad',
          700: '#1E3A8A',
          800: '#172d69'
        },
        ucgold: {
          50: '#fff9e8',
          100: '#fff0c2',
          200: '#ffe08a',
          300: '#ffd14d',
          400: '#FDB515',
          500: '#e5a200',
          600: '#cc9000',
          700: '#a87500',
          800: '#7e5900'
        },
      }
    }
  },
  plugins: [],
}
