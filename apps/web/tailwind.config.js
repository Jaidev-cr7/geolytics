/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'sans-serif'],
        display: ['Plus Jakarta Sans', 'Inter', '-apple-system', 'BlinkMacSystemFont', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      colors: {
        geo: {
          base: '#09080E',
          secondary: '#100D16',
          plum: '#24142C',
          purple: '#51245F',
          'purple-bright': '#783A91',
          magenta: '#852D83',
          'magenta-bright': '#A3339B',
          warm: '#48251F',
          lime: '#DFFF4F',
          'lime-hover': '#EBFF7A',
          ink: '#F5F1F7',
          'ink-secondary': '#B0A7B8',
          'ink-muted': '#81778B',
        },
      },
      borderRadius: {
        '2xl': '1rem',
        '3xl': '1.25rem',
      },
      boxShadow: {
        glass: '0 14px 40px -14px rgba(4, 2, 10, 0.72), inset 0 1px 0 rgba(255, 245, 255, 0.08)',
        'glass-elevated':
          '0 20px 56px -16px rgba(6, 2, 14, 0.82), inset 0 1px 0 rgba(255, 245, 255, 0.13)',
        'lime-glow': '0 0 0 1px rgba(223, 255, 79, 0.25), 0 8px 24px -6px rgba(223, 255, 79, 0.28)',
      },
    },
  },
  plugins: [],
};
