<template>
    <div v-if="picker"
      class="compare-picker month-picker" role="dialog" :aria-label="t('vue.monthPicker.chooseMonthlySnapshot')"
      :style="{ left: `${picker.left}px`, top: `${picker.top}px` }"
      @keydown.esc.stop="emit('close')" @pointerdown.stop @click.stop>
      <header><span>{{ t('vue.monthPicker.calendarDate', { value1: picker.year }) }}</span>
        <button type="button" class="compare-close" :aria-label="t('vue.dictionaryParallelReader.close')" @click="emit('close')">×</button>
      </header>
      <div class="compare-months">
        <button v-for="option in options" :key="option.key" type="button"
          :aria-pressed="option.moment === activeMoment"
          @click="emit('select', option)">{{ label(option.label) }}</button>
      </div>
      <div v-if="eventOptions.length" class="compare-months month-event-options">
        <button v-for="option in eventOptions" :key="option.key" type="button"
          :aria-pressed="option.moment === activeMoment"
          @click="emit('select', option)">{{ label(option.label) }}</button>
      </div>
    </div>
</template>
<script setup>
import { t, label } from '../text/dict.js';
/**
 * 年内月份与具体纪年事件截面选择器弹窗组件。
 * 在层级视图选定单一年份时，供用户按月份或当月有记载的具体事件时刻切换观测截面。
 */
defineProps({ picker: { type: Object, default: null }, options: { type: Array, default: () => [] }, eventOptions: { type: Array, default: () => [] }, activeMoment: { type: Number, default: null } });
const emit = defineEmits(['close', 'select']);
</script>
<style scoped src="./month_compare.css"></style>
