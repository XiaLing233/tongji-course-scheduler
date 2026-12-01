<template>
    <a-modal
        :open="open"
        title="导出课表为日历文件"
        ok-text="导出"
        cancel-text="取消"
        @ok="exportSchedule"
        @cancel="$emit('update:open', false)"
    >
        <a-alert
            v-if="hasStagedCourses"
            class="mb-4"
            type="warning"
            show-icon
            message="当前存在未保存的备选课程，本次仅导出已保存课程，如需包含请先点击“保存课表”"
        />
        <a-form layout="vertical">
            <a-form-item label="第 1 周周一日期" html-for="ics-first-week-monday" required>
                <a-date-picker
                    id="ics-first-week-monday"
                    class="w-full"
                    :value="firstWeekMonday"
                    value-format="YYYY-MM-DD"
                    @update:value="updateFirstWeekMonday"
                />
                <p v-if="dateNotice" class="mt-2 text-sm text-gray-600" role="status">{{ dateNotice }}</p>
            </a-form-item>
            <a-form-item label="课前提醒" html-for="ics-reminder-minutes">
                <a-select id="ics-reminder-minutes" v-model:value="reminderMinutes" :options="reminderOptions" />
            </a-form-item>
        </a-form>
        <p class="text-sm text-gray-600">法定节假日调休未包含在原始教学周数据中，导入日历后可在对应周次手动微调单次日程。</p>
    </a-modal>
</template>

<script lang="ts">
import { defineComponent } from 'vue';
import { CourseStatus, type stagedCourse } from '@/utils/myInterface';
import { errorNotify, successNotify, warningNotify } from '@/utils/notify';
import { alignToMonday, downloadICS, generateICS, ICS_CALENDAR_SUPPORT_HINT, supportsIcsExport } from '@/utils/icsRelated';

export default defineComponent({
    props: {
        open: { type: Boolean, required: true }
    },
    emits: ['update:open'],
    data() {
        return {
            firstWeekMonday: undefined as string | undefined,
            dateNotice: '',
            reminderMinutes: 5,
            reminderOptions: [
                { value: 0, label: '不提醒' },
                { value: 5, label: '提前 5 分钟' },
                { value: 10, label: '提前 10 分钟' },
                { value: 15, label: '提前 15 分钟' },
                { value: 30, label: '提前 30 分钟' }
            ]
        };
    },
    computed: {
        dateStorageKey(): string | undefined {
            const { calendarId } = this.$store.state.majorSelected;
            return supportsIcsExport(calendarId) ? `ics_first_week_monday_${calendarId}` : undefined;
        },
        hasStagedCourses(): boolean {
            return this.$store.state.commonLists.stagedCourses.some((course: stagedCourse) => course.status === CourseStatus.Staged);
        }
    },
    watch: {
        open: {
            immediate: true,
            handler(isOpen: boolean) {
                if (!isOpen) return;
                this.dateNotice = '';
                this.reminderMinutes = 5;
                const saved = this.dateStorageKey ? localStorage.getItem(this.dateStorageKey) : null;
                this.firstWeekMonday = saved ? alignToMonday(saved) || undefined : undefined;
            }
        }
    },
    methods: {
        updateFirstWeekMonday(value: string | null | undefined) {
            const date = value ?? '';
            const monday = alignToMonday(date);
            this.firstWeekMonday = monday || undefined;
            this.dateNotice = monday && monday !== date ? `已对齐到所选日期所在周的周一（${monday}）。` : '';

            if (!this.dateStorageKey) return;
            if (monday) localStorage.setItem(this.dateStorageKey, monday);
            else localStorage.removeItem(this.dateStorageKey);
        },
        exportSchedule() {
            const { calendarId } = this.$store.state.majorSelected;
            if (!supportsIcsExport(calendarId)) {
                warningNotify(ICS_CALENDAR_SUPPORT_HINT);
                return;
            }

            if (!this.firstWeekMonday) {
                warningNotify('请先选择第 1 周周一日期');
                return;
            }

            const { selectedCourses, stagedCourses } = this.$store.state.commonLists;
            const { events, skippedCourses, icsContent } = generateICS(selectedCourses, stagedCourses, {
                calendarId,
                firstWeekMonday: this.firstWeekMonday,
                reminderMinutes: this.reminderMinutes
            });

            if (events.length === 0) {
                const skippedNames = skippedCourses.length ? `：${skippedCourses.join('、')}` : '';
                errorNotify(`已保存课程中没有可导出的有效排课${skippedNames}`);
                return;
            }

            downloadICS(icsContent);
            if (skippedCourses.length > 0) {
                warningNotify(`课表 ICS 文件已导出，以下课程缺少有效排课，已跳过：${skippedCourses.join('、')}`);
            } else {
                successNotify('课表 ICS 文件导出成功');
            }
            this.$emit('update:open', false);
        }
    }
});
</script>
