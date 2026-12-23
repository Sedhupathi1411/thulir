import type { Theme } from 'vitepress';
import DefaultTheme from 'vitepress/theme';
import DataPreview from './DataPreview.vue';
import './custom.css';

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('DataPreview', DataPreview);
  },
} satisfies Theme;
