package com.demo.order;

import com.demo.common.DateUtil;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class OrderServiceImpl implements OrderService {
  private final OrderMapper orderMapper;

  public OrderServiceImpl(OrderMapper orderMapper) {
    this.orderMapper = orderMapper;
  }

  @Override
  public OrderVO findOrder(Long id) {
    OrderPO po = orderMapper.selectByOrderId(id);
    return toVo(po);
  }

  @Override
  @Transactional
  public Long createOrder(OrderVO cmd) {
    OrderPO po = new OrderPO();
    po.setOrderNo(DateUtil.formatToday());
    orderMapper.insert(po);
    return po.getId();
  }

  private OrderVO toVo(OrderPO po) {
    OrderVO vo = new OrderVO();
    vo.setId(po.getId());
    return vo;
  }
}
