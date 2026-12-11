import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';
import * as Notifications from 'expo-notifications';
import {
  AndroidAudioContentType,
  AndroidAudioUsage,
  AndroidImportance,
  AndroidNotificationVisibility,
} from 'expo-notifications';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { BottomTabInset, Fonts, MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

const ACCENT = '#3c87f7';
const SUCCESS = '#34c759';
const WARNING = '#f5a623';
const DANGER = '#ff453a';

const MINUTE_CHANNEL_ID = 'cindy-minute';
const FINISH_CHANNEL_ID = 'cindy-finish';

const MIN_DURATION = 1;
const MAX_DURATION = 60;
const DEFAULT_DURATION = 20;
const MINUTE_MS = 60_000;

type TimerStatus = 'idle' | 'running' | 'paused' | 'finished';
type NotificationStatus = 'unknown' | 'granted' | 'denied' | 'unsupported';

if (Platform.OS !== 'web') {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: false,
      shouldShowList: false,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
}

async function configureNotificationChannels() {
  if (Platform.OS !== 'android') {
    return;
  }

  await Notifications.setNotificationChannelAsync(MINUTE_CHANNEL_ID, {
    name: 'Cindy – Minuten-Signal',
    description: 'Kurzes Signal nach jeder vollendeten Minute',
    importance: AndroidImportance.MAX,
    sound: 'beep.wav',
    audioAttributes: {
      usage: AndroidAudioUsage.ALARM,
      contentType: AndroidAudioContentType.SONIFICATION,
    },
    vibrationPattern: [0, 120, 80, 120],
    enableVibrate: true,
    enableLights: false,
    showBadge: false,
    lockscreenVisibility: AndroidNotificationVisibility.PUBLIC,
  });

  await Notifications.setNotificationChannelAsync(FINISH_CHANNEL_ID, {
    name: 'Cindy – Fertig-Signal',
    description: 'Signal am Ende der Cindy-Einheit',
    importance: AndroidImportance.MAX,
    sound: 'finish.wav',
    audioAttributes: {
      usage: AndroidAudioUsage.ALARM,
      contentType: AndroidAudioContentType.SONIFICATION,
    },
    vibrationPattern: [0, 200, 100, 200, 100, 300],
    enableVibrate: true,
    enableLights: false,
    showBadge: false,
    lockscreenVisibility: AndroidNotificationVisibility.PUBLIC,
  });
}

async function ensureNotificationPermission() {
  if (Platform.OS === 'web') {
    return false;
  }

  const current = await Notifications.getPermissionsAsync();
  if (current.granted) {
    return true;
  }
  if (!current.canAskAgain) {
    return false;
  }

  const requested = await Notifications.requestPermissionsAsync();
  return requested.granted;
}

function formatTime(remainingMs: number) {
  const totalSeconds = Math.ceil(Math.max(0, remainingMs) / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export default function CindyScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();

  const [durationMinutes, setDurationMinutes] = useState(DEFAULT_DURATION);
  const [status, setStatus] = useState<TimerStatus>('idle');
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [accumulatedMs, setAccumulatedMs] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [notificationStatus, setNotificationStatus] = useState<NotificationStatus>(
    Platform.OS === 'web' ? 'unsupported' : 'unknown'
  );

  const beepPlayerRef = useRef<AudioPlayer | null>(null);
  const finishPlayerRef = useRef<AudioPlayer | null>(null);
  const scheduledIdsRef = useRef<string[]>([]);
  const scheduleTokenRef = useRef(0);
  const lastMinuteRef = useRef(0);
  const finishedRef = useRef(false);
  const resyncOnResumeRef = useRef(false);
  const suppressFinishSoundRef = useRef(false);
  const appStateRef = useRef(AppState.currentState);

  useEffect(() => {
    const beepPlayer = createAudioPlayer(require('@/assets/sounds/beep.wav'));
    const finishPlayer = createAudioPlayer(require('@/assets/sounds/finish.wav'));

    beepPlayerRef.current = beepPlayer;
    finishPlayerRef.current = finishPlayer;

    setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: false,
      interruptionMode: 'mixWithOthers',
    }).catch((error) => {
      console.warn('Audio-Modus konnte nicht gesetzt werden:', error);
    });

    return () => {
      beepPlayerRef.current = null;
      finishPlayerRef.current = null;
      beepPlayer.remove();
      finishPlayer.remove();
    };
  }, []);

  const playSound = useCallback(async (player: AudioPlayer | null) => {
    if (!player) {
      return;
    }

    try {
      await player.seekTo(0);
      player.play();
    } catch (error) {
      console.warn('Signalton konnte nicht abgespielt werden:', error);
    }
  }, []);

  const cancelScheduledNotifications = useCallback(async () => {
    scheduleTokenRef.current += 1;

    const ids = scheduledIdsRef.current;
    scheduledIdsRef.current = [];

    await Promise.all(
      ids.map((id) =>
        Notifications.cancelScheduledNotificationAsync(id).catch(() => undefined)
      )
    );
  }, []);

  const scheduleNotifications = useCallback(
    async (baseElapsedMs: number, segmentStartedAt: number, totalMs: number) => {
      if (Platform.OS === 'web') {
        return;
      }

      const token = scheduleTokenRef.current + 1;
      scheduleTokenRef.current = token;

      try {
        await configureNotificationChannels();

        const granted = await ensureNotificationPermission();
        if (token !== scheduleTokenRef.current) {
          return;
        }

        setNotificationStatus(granted ? 'granted' : 'denied');
        if (!granted) {
          return;
        }

        const totalMinutes = Math.round(totalMs / MINUTE_MS);
        const firstMinute = Math.floor(baseElapsedMs / MINUTE_MS) + 1;
        const ids: string[] = [];

        for (let minute = firstMinute; minute <= totalMinutes; minute += 1) {
          if (token !== scheduleTokenRef.current) {
            return;
          }

          const triggerAt = segmentStartedAt + minute * MINUTE_MS - baseElapsedMs;
          if (triggerAt <= Date.now() + 500) {
            continue;
          }

          const isFinish = minute === totalMinutes;
          const id = await Notifications.scheduleNotificationAsync({
            content: {
              title: isFinish ? 'Cindy beendet' : `Minute ${minute} geschafft`,
              body: isFinish
                ? `${totalMinutes} Minuten Cindy – stark!`
                : 'Weiter geht’s – die nächste Minute läuft.',
              sound: isFinish ? 'finish.wav' : 'beep.wav',
              priority: Notifications.AndroidNotificationPriority.MAX,
              color: ACCENT,
              data: { cindyMinute: minute, cindyFinished: isFinish },
            },
            trigger: {
              type: Notifications.SchedulableTriggerInputTypes.DATE,
              date: new Date(triggerAt),
              channelId: isFinish ? FINISH_CHANNEL_ID : MINUTE_CHANNEL_ID,
              delivery: 'bestEffort',
            },
          });

          if (token !== scheduleTokenRef.current) {
            await Notifications.cancelScheduledNotificationAsync(id).catch(
              () => undefined
            );
            return;
          }

          ids.push(id);
          scheduledIdsRef.current = ids;
        }
      } catch (error) {
        console.warn('Benachrichtigungen konnten nicht geplant werden:', error);
      }
    },
    []
  );

  useEffect(() => {
    if (Platform.OS === 'web') {
      return;
    }

    let active = true;

    configureNotificationChannels()
      .catch((error) => {
        console.warn('Benachrichtigungskanäle konnten nicht angelegt werden:', error);
      })
      .finally(() => {
        Notifications.getPermissionsAsync()
          .then((permissions) => {
            if (active) {
              setNotificationStatus(permissions.granted ? 'granted' : 'denied');
            }
          })
          .catch(() => undefined);
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      const previousState = appStateRef.current;
      appStateRef.current = nextState;

      if (nextState !== 'active' || previousState === 'active') {
        return;
      }

      resyncOnResumeRef.current = true;

      if (Platform.OS !== 'web') {
        Notifications.getPermissionsAsync()
          .then((permissions) => {
            setNotificationStatus(permissions.granted ? 'granted' : 'denied');
          })
          .catch(() => undefined);
      }
    });

    return () => subscription.remove();
  }, []);

  useEffect(() => {
    return () => {
      void cancelScheduledNotifications();
    };
  }, [cancelScheduledNotifications]);

  const totalMs = durationMinutes * MINUTE_MS;

  const finishSession = useCallback(
    (suppressSound: boolean) => {
      if (finishedRef.current) {
        return;
      }
      finishedRef.current = true;

      setStatus('finished');
      setStartedAt(null);
      setAccumulatedMs(durationMinutes * MINUTE_MS);
      setNow(Date.now());
      lastMinuteRef.current = durationMinutes;
      void cancelScheduledNotifications();

      if (!suppressSound) {
        void playSound(finishPlayerRef.current);
      }
    },
    [cancelScheduledNotifications, durationMinutes, playSound]
  );

  useEffect(() => {
    if (status !== 'running' || startedAt === null) {
      return;
    }

    const tick = () => {
      const nowMs = Date.now();
      const elapsedMs = accumulatedMs + (nowMs - startedAt);
      setNow(nowMs);

      if (resyncOnResumeRef.current) {
        resyncOnResumeRef.current = false;
        lastMinuteRef.current = Math.floor(elapsedMs / MINUTE_MS);

        if (elapsedMs >= totalMs) {
          suppressFinishSoundRef.current = true;
        }
      }

      if (elapsedMs >= totalMs) {
        const suppressSound = suppressFinishSoundRef.current;
        suppressFinishSoundRef.current = false;
        finishSession(suppressSound);
        return;
      }

      const currentMinute = Math.floor(elapsedMs / MINUTE_MS);
      if (currentMinute > lastMinuteRef.current) {
        lastMinuteRef.current = currentMinute;
        void playSound(beepPlayerRef.current);
      }
    };

    tick();
    const interval = setInterval(tick, 200);
    return () => clearInterval(interval);
  }, [
    accumulatedMs,
    finishSession,
    playSound,
    startedAt,
    status,
    totalMs,
  ]);

  const elapsedMs =
    status === 'running' && startedAt !== null
      ? accumulatedMs + (now - startedAt)
      : accumulatedMs;
  const clampedElapsedMs = Math.min(elapsedMs, totalMs);
  const remainingMs = Math.max(0, totalMs - clampedElapsedMs);
  const progress = totalMs === 0 ? 0 : clampedElapsedMs / totalMs;
  const currentMinute = Math.min(
    durationMinutes,
    Math.max(1, Math.floor(clampedElapsedMs / MINUTE_MS) + 1)
  );

  const durationLocked = status === 'running' || status === 'paused';
  const canReset = status !== 'idle';

  const resetTimer = useCallback(() => {
    setStatus('idle');
    setStartedAt(null);
    setAccumulatedMs(0);
    setNow(Date.now());
    lastMinuteRef.current = 0;
    finishedRef.current = false;
    resyncOnResumeRef.current = false;
    suppressFinishSoundRef.current = false;
    void cancelScheduledNotifications();
  }, [cancelScheduledNotifications]);

  const handlePrimaryPress = () => {
    if (status === 'running') {
      const elapsed = accumulatedMs + (startedAt === null ? 0 : Date.now() - startedAt);

      if (elapsed >= totalMs) {
        finishSession(false);
        return;
      }

      setAccumulatedMs(elapsed);
      setStartedAt(null);
      setNow(Date.now());
      setStatus('paused');
      void cancelScheduledNotifications();
      return;
    }

    const baseElapsedMs = status === 'finished' ? 0 : accumulatedMs;
    const nowMs = Date.now();

    finishedRef.current = false;
    resyncOnResumeRef.current = false;
    suppressFinishSoundRef.current = false;
    lastMinuteRef.current = Math.floor(baseElapsedMs / MINUTE_MS);

    setAccumulatedMs(baseElapsedMs);
    setStartedAt(nowMs);
    setNow(nowMs);
    setStatus('running');

    void scheduleNotifications(baseElapsedMs, nowMs, totalMs);
  };

  const adjustDuration = (delta: number) => {
    if (durationLocked) {
      return;
    }

    const nextDuration = Math.min(
      MAX_DURATION,
      Math.max(MIN_DURATION, durationMinutes + delta)
    );
    if (nextDuration === durationMinutes) {
      return;
    }

    resetTimer();
    setDurationMinutes(nextDuration);
  };

  const statusLabel =
    status === 'running'
      ? 'Läuft'
      : status === 'paused'
        ? 'Pausiert'
        : status === 'finished'
          ? 'Fertig'
          : 'Bereit';

  const statusColor =
    status === 'running'
      ? ACCENT
      : status === 'paused'
        ? WARNING
        : status === 'finished'
          ? SUCCESS
          : theme.textSecondary;

  const primaryLabel =
    status === 'running'
      ? 'Pause'
      : status === 'paused'
        ? 'Weiter'
        : status === 'finished'
          ? 'Nochmal'
          : 'Start';

  const minuteLabel =
    status === 'finished'
      ? 'Einheit abgeschlossen'
      : status === 'running' || status === 'paused'
        ? `Minute ${currentMinute} von ${durationMinutes}`
        : `${durationMinutes} Minuten geplant`;

  const notificationText =
    notificationStatus === 'granted'
      ? 'Minuten-Signal aktiv – auch bei gesperrtem Handy.'
      : notificationStatus === 'denied'
        ? 'Benachrichtigungen sind aus. Das Signal kommt nur bei geöffneter App.'
        : notificationStatus === 'unsupported'
          ? 'Im Browser kommt das Signal nur bei geöffneter App.'
          : 'Benachrichtigungen werden geprüft …';

  const notificationColor =
    notificationStatus === 'granted'
      ? SUCCESS
      : notificationStatus === 'denied'
        ? DANGER
        : theme.textSecondary;

  return (
    <ScrollView
      style={[styles.scrollView, { backgroundColor: theme.background }]}
      contentContainerStyle={[
        styles.scrollContent,
        {
          paddingTop: insets.top + Spacing.five,
          paddingBottom: insets.bottom + BottomTabInset + Spacing.five,
          paddingLeft: insets.left + Spacing.four,
          paddingRight: insets.right + Spacing.four,
        },
      ]}>
      <View style={styles.content}>
        <View style={styles.header}>
          <ThemedText type="smallBold" style={styles.eyebrow}>
            CINDY
          </ThemedText>
          <ThemedText type="subtitle" style={styles.centerText}>
            Minuten-Timer
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary" style={styles.centerText}>
            Jede Minute ein klares Signal – auch wenn das Handy gesperrt ist.
          </ThemedText>
        </View>

        <ThemedView type="backgroundElement" style={styles.timerCard}>
          <View style={styles.statusRow}>
            <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
            <ThemedText type="smallBold" themeColor="textSecondary">
              {statusLabel}
            </ThemedText>
          </View>

          <ThemedText
            accessibilityLabel={`Verbleibende Zeit ${formatTime(remainingMs)}`}
            style={[styles.time, { color: theme.text }]}>
            {formatTime(remainingMs)}
          </ThemedText>

          <ThemedText type="small" themeColor="textSecondary">
            {minuteLabel}
          </ThemedText>

          <View style={[styles.progressTrack, { backgroundColor: theme.backgroundSelected }]}>
            <View
              style={[styles.progressFill, { width: `${Math.round(progress * 100)}%` }]}
            />
          </View>

          <View style={styles.controls}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={primaryLabel}
              onPress={handlePrimaryPress}
              style={({ pressed }) => [
                styles.primaryButton,
                pressed && styles.buttonPressed,
              ]}>
              <ThemedText type="smallBold" style={styles.primaryButtonText}>
                {primaryLabel}
              </ThemedText>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Timer zurücksetzen"
              disabled={!canReset}
              onPress={resetTimer}
              style={({ pressed }) => [
                styles.secondaryButton,
                !canReset && styles.buttonDisabled,
                pressed && styles.buttonPressed,
              ]}>
              <ThemedText type="smallBold" themeColor={canReset ? 'text' : 'textSecondary'}>
                Zurücksetzen
              </ThemedText>
            </Pressable>
          </View>
        </ThemedView>

        <ThemedView type="backgroundElement" style={styles.settingsCard}>
          <View style={styles.settingRow}>
            <View style={styles.settingLabel}>
              <ThemedText type="smallBold">Dauer</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {MIN_DURATION}–{MAX_DURATION} Minuten
              </ThemedText>
            </View>

            <View style={styles.stepper}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Dauer um eine Minute verringern"
                disabled={durationLocked || durationMinutes <= MIN_DURATION}
                onPress={() => adjustDuration(-1)}
                style={({ pressed }) => [
                  styles.stepButton,
                  (durationLocked || durationMinutes <= MIN_DURATION) &&
                    styles.buttonDisabled,
                  pressed && styles.buttonPressed,
                ]}>
                <ThemedText style={styles.stepSymbol}>−</ThemedText>
              </Pressable>

              <ThemedText type="smallBold" style={styles.stepValue}>
                {durationMinutes} min
              </ThemedText>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Dauer um eine Minute erhöhen"
                disabled={durationLocked || durationMinutes >= MAX_DURATION}
                onPress={() => adjustDuration(1)}
                style={({ pressed }) => [
                  styles.stepButton,
                  (durationLocked || durationMinutes >= MAX_DURATION) &&
                    styles.buttonDisabled,
                  pressed && styles.buttonPressed,
                ]}>
                <ThemedText style={styles.stepSymbol}>+</ThemedText>
              </Pressable>
            </View>
          </View>

          <View style={[styles.divider, { backgroundColor: theme.backgroundSelected }]} />

          <View style={styles.signalBlock}>
            <View style={styles.signalRow}>
              <View style={[styles.statusDot, { backgroundColor: notificationColor }]} />
              <ThemedText type="small" themeColor="textSecondary" style={styles.signalText}>
                {notificationText}
              </ThemedText>
            </View>

            {notificationStatus === 'denied' && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Benachrichtigungs-Einstellungen öffnen"
                onPress={() => {
                  void Linking.openSettings();
                }}
                style={({ pressed }) => pressed && styles.buttonPressed}>
                <ThemedText type="linkPrimary">Einstellungen öffnen</ThemedText>
              </Pressable>
            )}
          </View>
        </ThemedView>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Signalton testen"
          onPress={() => {
            void playSound(beepPlayerRef.current);
          }}
          style={({ pressed }) => [styles.testButton, pressed && styles.buttonPressed]}>
          <ThemedText type="linkPrimary">Signal testen</ThemedText>
        </Pressable>

        <ThemedText type="small" themeColor="textSecondary" style={styles.footnote}>
          Hinweis: Im iOS-Stummmodus oder bei aktivem Fokus kann das System-Signal stumm
          bleiben. Die App spielt den Ton bei geöffneter App auch im Stummmodus ab.
        </ThemedText>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    alignItems: 'center',
  },
  content: {
    width: '100%',
    maxWidth: Math.min(MaxContentWidth, 560),
    gap: Spacing.four,
  },
  header: {
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.two,
  },
  eyebrow: {
    color: ACCENT,
    letterSpacing: 4,
  },
  centerText: {
    textAlign: 'center',
  },
  timerCard: {
    borderRadius: Spacing.four,
    padding: Spacing.four,
    alignItems: 'center',
    gap: Spacing.two,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  time: {
    fontFamily: Fonts.mono,
    fontSize: 72,
    lineHeight: 84,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    letterSpacing: 2,
    marginTop: Spacing.one,
  },
  progressTrack: {
    alignSelf: 'stretch',
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
    marginTop: Spacing.two,
  },
  progressFill: {
    height: '100%',
    borderRadius: 3,
    backgroundColor: ACCENT,
  },
  controls: {
    flexDirection: 'row',
    alignSelf: 'stretch',
    gap: Spacing.two,
    marginTop: Spacing.three,
  },
  primaryButton: {
    flex: 1,
    minHeight: 52,
    borderRadius: Spacing.three,
    backgroundColor: ACCENT,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.three,
  },
  primaryButtonText: {
    color: '#ffffff',
  },
  secondaryButton: {
    minHeight: 52,
    borderRadius: Spacing.three,
    borderWidth: 1,
    borderColor: 'rgba(128, 128, 128, 0.35)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.three,
  },
  buttonPressed: {
    opacity: 0.65,
  },
  buttonDisabled: {
    opacity: 0.4,
  },
  settingsCard: {
    borderRadius: Spacing.four,
    padding: Spacing.four,
    gap: Spacing.three,
  },
  settingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
  },
  settingLabel: {
    gap: Spacing.half,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  stepButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(128, 128, 128, 0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepSymbol: {
    fontSize: 22,
    lineHeight: 26,
    fontWeight: '600',
  },
  stepValue: {
    minWidth: 62,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    alignSelf: 'stretch',
  },
  signalBlock: {
    gap: Spacing.two,
  },
  signalRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.two,
  },
  signalText: {
    flex: 1,
  },
  testButton: {
    alignSelf: 'center',
    paddingVertical: Spacing.one,
  },
  footnote: {
    textAlign: 'center',
    paddingHorizontal: Spacing.two,
  },
});
