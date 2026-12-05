/* Reduced replay of the decompiled native attack path, generalized to N baked events.
 * Frame zero is a successful cast.
 * Character::OnTick -> Entity::OnTick: state machine, then cooldown.
 * BattleController::OnTick: coroutine simulator, then late animator tick.
 * Each hit waits for its own baked event; the post delay starts after the last hit.
 */
#include <stdint.h>

#define MAX_EVENTS 16

typedef int32_t (*RoundWait)(int64_t duration);

typedef struct {
    int64_t cooldown;
    int64_t duration;
    int64_t step;
    int64_t largest_resettable_remainder;
    int64_t largest_ready_remainder;
    float animation_step;
    int32_t event_count;
    float event_time[MAX_EVENTS];
    int32_t duration_matches_cooldown;
    int32_t target_search_period;
    int32_t first_timed_frame;
    int32_t timed_step;
} Timing;

enum StartSource { STATE_TICK = 1, FINISH_CALLBACK = 2 };

typedef struct {
    int64_t remaining_at_finish;
    int32_t start;
    int32_t finish;
    int32_t next_start;
    int32_t next_start_source;
    int32_t event_count_seen;
    int32_t reset_cooldown;
    int32_t event_dispatch[MAX_EVENTS];
    int32_t event_consume[MAX_EVENTS];
} Cycle;

static int try_start(int frame, int source, const Timing *timing, Cycle *cycles,
                     int count, int *index, int *next_search_allowed)
{
    if (frame < *next_search_allowed) {
        return 0;
    }
    cycles[*index].next_start = frame;
    cycles[*index].next_start_source = source;
    ++*index;
    *next_search_allowed = frame + timing->target_search_period;
    if (*index < count) {
        cycles[*index].start = frame;
    }
    return 1;
}

int replay_attacks(const Timing *timing, RoundWait round_wait, Cycle *cycles, int count)
{
    if (count <= 0 || timing->step <= 0) {
        return 0;
    }
    if (timing->event_count < 0 || timing->event_count > MAX_EVENTS) {
        return 0;
    }
    if (timing->event_count > 0 && timing->first_timed_frame < 0 && timing->animation_step <= 0) {
        return 0;
    }

    int index = 0;
    int casting = 1;
    int finish_due = -1;
    int next_search_allowed = timing->target_search_period;
    int64_t remaining = timing->cooldown;
    float animation_time = 0;
    int dispatched = 0;
    int consumed = 0;

    for (int frame = 0; frame < 32768 && index < count; ++frame) {
        Cycle *cast = &cycles[index];

        // Entity::OnTick ticks the state machine before the ability list.
        if (!casting && frame >= next_search_allowed && remaining <= timing->largest_ready_remainder) {
            if (!try_start(frame, STATE_TICK, timing, cycles, count, &index, &next_search_allowed)) {
                return 0;  // The uninterrupted constant-target path did not apply.
            }
            if (index == count) {
                break;
            }
            cast = &cycles[index];
            casting = 1;
            remaining = timing->cooldown;
            animation_time = 0;
            dispatched = consumed = 0;
            finish_due = -1;
        }

        // Ability::IsOnFirstCastFrame skips decrement on a new cast's start tick.
        if (frame != cast->start) {
            remaining = remaining > timing->step ? remaining - timing->step : 0;
        }

        // Animation events are consumed after dispatch; timed volleys have precomputed wait offsets.
        int timed_due = timing->timed_step > 0 && consumed < timing->event_count &&
            (consumed == 0 ? timing->first_timed_frame >= 0 && frame == cast->start + timing->first_timed_frame
                           : frame == cast->event_consume[consumed - 1] + timing->timed_step);
        if (casting && (dispatched > consumed || timed_due)) {
            cast->event_consume[consumed] = frame;
            ++consumed;
            if (consumed == timing->event_count) {
                const int64_t elapsed = (int64_t)(frame - cast->start) * timing->step;
                const int64_t delay = timing->duration - elapsed;
                finish_due = frame + round_wait(delay > 0 ? delay : 0);
            }
        }

        if (casting && frame == finish_due) {
            cast->finish = frame;
            cast->remaining_at_finish = remaining;
            cast->event_count_seen = consumed;
            casting = 0;
            if (timing->duration_matches_cooldown && remaining <= timing->largest_resettable_remainder) {
                remaining = 0;
                cast->reset_cooldown = 1;
            }

            // FinishIfNot invokes the callback after OnCastEnd and cooldown reset.
            if (frame >= next_search_allowed && remaining <= timing->largest_ready_remainder) {
                if (!try_start(frame, FINISH_CALLBACK, timing, cycles, count, &index, &next_search_allowed)) {
                    return 0;
                }
                if (index == count) {
                    break;
                }
                cast = &cycles[index];
                casting = 1;
                remaining = timing->cooldown;
                animation_time = 0;
                dispatched = consumed = 0;
                finish_due = -1;
            }
        }

        // No animation event: the hit is at cast start, the post delay covers the cooldown.
        // Scheduled after the finish block so a same-frame callback start also gets its timer.
        if (casting && timing->event_count == 0 && finish_due < 0) {
            finish_due = frame + round_wait(timing->duration);
        }

        // ObjectManager::OnLateFixedUpdate -> Unit::OnLateTick -> animator.
        int animation_events = timing->timed_step == 0 ? timing->event_count : timing->first_timed_frame < 0;
        if (casting && dispatched < animation_events) {
            animation_time += timing->animation_step;
            while (dispatched < animation_events && animation_time > timing->event_time[dispatched]) {
                cast->event_dispatch[dispatched] = frame;
                ++dispatched;
            }
        }
    }
    return index == count;
}
