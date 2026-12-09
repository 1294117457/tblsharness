import { http } from './client';

export function fetchOrder(id: number) {
  return http.get(`/orders/${id}`);
}
