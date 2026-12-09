import { createRouter, createWebHistory } from 'vue-router';
import OrderPage from '../views/OrderPage.vue';

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/orders', name: 'orders', component: OrderPage },
  ],
});
