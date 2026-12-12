<template>
    <div v-if="picker" class="compare-picker" role="dialog" :aria-label="t('vue.comparisonPicker.chooseComparisonSnapshot')"
      :style="{ left: `${picker.left}px`, top: `${picker.top}px` }"
      @keydown.esc.stop="emit('close')" @pointerdown.stop @click.stop>
      <header>
        <span>{{ currentText }} →</span>
        <input v-model="yearModel" type="number" inputmode="numeric" :min="minYear" :max="maxYear"
          :aria-label="t('vue.comparisonPicker.comparisonYear')" :title="t('vue.comparisonPicker.pressEnterToCompareWithTheEndOf')"
          @keydown.enter.prevent="options.length && emit('select', options.at(-1))" />{{ t('vue.comparisonPicker.year') }}
        <button type="button" class="compare-close" :aria-label="t('vue.dictionaryParallelReader.close')" @click="emit('close')">×</button>
      </header>
      <div v-if="year != null" class="compare-months">
        <button v-for="option in options" :key="option.key" type="button" :title="label(option.title)"
          @click="emit('select', option)">{{ label(option.label) }}</button>
      </div>
      <p v-else class="compare-hint">{{ minYear }}–{{ maxYear }}</p>
    </div></template>
<script setup>
import { t, label } from '../text/dict.js';
/**
 * 截面比较选择器弹窗组件。
 * 提供当前时间截面与目标年份、年内分段或月末截面的对比选择交互，支持输入年份回车直选年末截面。
 */
import { computed } from 'vue';
const props = defineProps({ picker: { type: Object, default: null }, currentText: String, yearInput: [String, Number], year: { type: Number, default: null }, minYear: Number, maxYear: Number, options: { type: Array, default: () => [] } });
const emit = defineEmits(['close', 'select', 'update:yearInput']);
/**
 * 双向绑定比较目标年份输入值的计算属性代理。
 * @type {import('vue').WritableComputedRef<string|number|undefined>}
 */
const yearModel = computed({ get: () => props.yearInput, set: value => emit('update:yearInput', value) });
</script>
<style scoped src="./month_compare.css"></style>
