package com.demo.order;

import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/orders")
public class OrderController {
  private final OrderService orderService;

  public OrderController(OrderService orderService) {
    this.orderService = orderService;
  }

  @GetMapping("/{id}")
  public OrderVO getOrder(@PathVariable Long id) {
    return orderService.findOrder(id);
  }

  @PostMapping
  public Long createOrder(@RequestBody OrderVO cmd) {
    return orderService.createOrder(cmd);
  }
}
