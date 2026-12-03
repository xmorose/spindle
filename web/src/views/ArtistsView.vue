<script setup lang="ts">
import { ref, computed } from "vue";
import { api } from "@/api/client";
import { useRangedResource } from "@/composables/useRangedResource";
import { cleanArtist, formatNumber } from "@/lib/format";
import CoverGrid, { type CoverItem } from "@/components/CoverGrid.vue";
import { usePlayEntity } from "@/composables/usePlayEntity";
import SearchInput from "@/components/SearchInput.vue";
import SkeletonGrid from "@/components/ui/SkeletonGrid.vue";
import { useCoverAccent } from "@/composables/useCoverAccent";

const res = useRangedResource((p) => api.topArtists({ ...p, limit: 200 }));
const q = ref("");
const items = computed<CoverItem[]>(() =>
  (res.data.value ?? []).map((a) => ({
    id: a.artistId, title: cleanArtist(a.name), value: `${formatNumber(a.plays)} ${a.plays === 1 ? "play" : "plays"}`, coverId: a.image ?? a.coverArt, to: `/artists/${a.artistId}`,
  })),
);
const filtered = computed(() => {
  const s = q.value.trim().toLowerCase();
  return s ? items.value.filter((i) => i.title.toLowerCase().includes(s)) : items.value;
});
const firstLoad = computed(() => res.loading.value && res.data.value === null);
const { playArtist, busyId } = usePlayEntity();
useCoverAccent(() => res.data.value?.[0]?.image ?? res.data.value?.[0]?.coverArt ?? null);
</script>

<template>
  <div class="py-2 rise">
    <div class="mb-7 flex flex-wrap items-center justify-between gap-4">
      <h1 class="text-3xl font-black tracking-tight">Artists</h1>
      <SearchInput v-model="q" class="max-w-xs" placeholder="Search artists…" />
    </div>
    <SkeletonGrid v-if="firstLoad" />
    <CoverGrid v-else :items="filtered" playable :busy-id="busyId" :empty-label="q.trim() ? `No artists match '${q.trim()}'.` : 'Nothing here yet.'" @play="(it) => playArtist(it.id)" />
  </div>
</template>
