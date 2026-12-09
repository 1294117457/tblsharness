package com.demo.order;

public interface OrderService {
  OrderVO findOrder(Long id);
  Long createOrder(OrderVO cmd);
}
