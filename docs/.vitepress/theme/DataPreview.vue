<script setup lang="ts">
import { computed, ref, useId } from 'vue';

interface Table {
  name: string;
  total: number;
  columns: string[];
  rows: { value: string | number | null; marked?: boolean }[][];
}

// `legend` says what the highlighted cells mean, `open` is the table to show first
const props = defineProps<{ title: string; tables: Table[]; legend?: string; open?: string }>();

const id = useId();
const selected = ref(
  Math.max(
    0,
    props.tables.findIndex((item) => item.name === props.open),
  ),
);
const table = computed(() => props.tables[selected.value]);
const hasMarks = computed(() => table.value.rows.some((row) => row.some((cell) => cell.marked)));
const isNumeric = (index: number) =>
  table.value.rows.every(({ [index]: cell }) => /^\d+(\.\d+)?$/.test(String(cell.value)));

// Long text wraps, so that it does not push the other columns out of view
const isLong = (index: number) =>
  table.value.rows.some(({ [index]: cell }) => String(cell.value).length > 40);

function move(event: KeyboardEvent, step: number) {
  selected.value = (selected.value + step + props.tables.length) % props.tables.length;
  const tabs = (event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role=tab]');
  tabs[selected.value].focus();
}
</script>

<template>
  <figure class="data-preview">
    <figcaption>{{ title }}</figcaption>
    <div
      class="tabs"
      role="tablist"
      :aria-label="title"
      @keydown.right.prevent="move($event, 1)"
      @keydown.left.prevent="move($event, -1)"
    >
      <button
        v-for="(item, index) in tables"
        :id="`${id}-tab-${index}`"
        :key="item.name"
        type="button"
        role="tab"
        :aria-selected="index === selected"
        :aria-controls="`${id}-panel`"
        :tabindex="index === selected ? 0 : -1"
        @click="selected = index"
      >
        {{ item.name }} <span>{{ item.total }}</span>
      </button>
    </div>
    <div :id="`${id}-panel`" class="rows" role="tabpanel" tabindex="0" :aria-labelledby="`${id}-tab-${selected}`">
      <table>
        <thead>
          <tr>
            <th v-for="(column, index) in table.columns" :key="column" :class="{ numeric: isNumeric(index) }">
              {{ column }}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, rowIndex) in table.rows" :key="rowIndex">
            <td
              v-for="(cell, index) in row"
              :key="index"
              :class="{ numeric: isNumeric(index), marked: cell.marked, long: isLong(index), empty: cell.value === null }"
            >
              {{ cell.value ?? 'null' }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-if="(legend && hasMarks) || table.rows.length < table.total" class="notes">
      <span v-if="legend && hasMarks"><i class="swatch" /> {{ legend }}</span>
      <span v-if="table.rows.length < table.total">
        First {{ table.rows.length }} of {{ table.total }} rows
      </span>
    </p>
  </figure>
</template>

<style scoped>
.data-preview {
  margin: 20px 0;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  overflow: hidden;
}
figcaption {
  padding: 10px 16px 4px;
  font-size: 14px;
  font-weight: 600;
}
.tabs {
  display: flex;
  overflow-x: auto;
  padding: 0 8px;
  border-bottom: 1px solid var(--vp-c-divider);
}
.tabs button {
  padding: 6px 8px;
  border-bottom: 2px solid transparent;
  color: var(--vp-c-text-2);
  font-size: 13px;
  white-space: nowrap;
}
.tabs button:hover {
  color: var(--vp-c-text-1);
}
.tabs button[aria-selected='true'] {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}
.tabs button:focus-visible,
.rows:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: -2px;
}
.tabs span {
  color: var(--vp-c-text-2);
  font-size: 12px;
}
.rows {
  overflow-x: auto;
}
.rows table {
  display: table;
  width: 100%;
  margin: 0;
  border-collapse: separate;
  border-spacing: 0;
  font-size: 13px;
  line-height: 20px;
}
.rows tr,
.rows tr:nth-child(2n) {
  border: 0;
  background: none;
}
.rows th,
.rows td {
  padding: 5px 12px;
  border: 0;
  border-bottom: 1px solid var(--vp-c-divider);
  font-size: 13px;
  white-space: nowrap;
}
.rows tr:last-child td {
  border-bottom: 0;
}
.rows th {
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font-family: var(--vp-font-family-mono);
  font-size: 12px;
  font-weight: 500;
  text-align: left;
}
.rows .numeric {
  font-variant-numeric: tabular-nums;
  text-align: right;
}
.rows .long {
  min-width: 180px;
  white-space: normal;
}
.rows .empty {
  color: var(--vp-c-text-3);
}
.rows td.marked,
.swatch {
  background: var(--vp-c-warning-soft);
}
.notes {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 20px;
  margin: 0;
  padding: 8px 16px;
  border-top: 1px solid var(--vp-c-divider);
  color: var(--vp-c-text-2);
  font-size: 12px;
  line-height: 18px;
}
.swatch {
  display: inline-block;
  width: 12px;
  height: 12px;
  margin-right: 4px;
  border-radius: 3px;
  vertical-align: -1px;
}
@media (max-width: 640px) {
  .rows th,
  .rows td {
    padding: 5px 8px;
  }
  .rows td {
    min-width: 0;
    white-space: normal;
  }
}
</style>
