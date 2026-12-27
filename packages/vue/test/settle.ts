import { nextTick } from "vue";

export async function settle() {
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
}
