package com.demo.misc;

public class AmbiguousWorker {
  private int state;

  public int compute(int x) {
    this.state += x;
    return this.state;
  }
}
