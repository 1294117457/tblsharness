<template>
  <div>Orders</div>
</template>
<script setup lang="ts">
import { fetchOrder } from '../api/order';

export function loadOrder(id: number) {
  return fetchOrder(id);
}
</script>
