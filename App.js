import React, { useState, useEffect, useRef } from 'react';
import { StyleSheet, Text, View, TouchableOpacity, Platform, Modal, ScrollView, StatusBar } from 'react-native';
import { SafeAreaView, SafeAreaProvider } from 'react-native-safe-area-context';
import Svg, { Defs, RadialGradient, Stop, Circle as SvgCircle } from 'react-native-svg';
import AsyncStorage from '@react-native-async-storage/async-storage';
import VIForegroundService from '@supersami/rn-foreground-service';
import { startMockHR } from './utils/mockBLE';
import { getZone } from './utils/zones';

const DEV_MODE = true;

const HR_SERVICE_UUID = '0000180d-0000-1000-8000-00805f9b34fb';
const HR_CHARACTERISTIC_UUID = '00002a37-0000-1000-8000-00805f9b34fb';

// react-native-ble-plx uses native modules unavailable on web.
// Only require it at runtime on native platforms to avoid crashing the web bundle.
const BleManager =
  !DEV_MODE && Platform.OS !== 'web'
    ? require('react-native-ble-plx').BleManager
    : null;

export default function App() {
  const [hr, setHr] = useState(null);
  const [connected, setConnected] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [recording, setRecording] = useState(false);
  const [startTime, setStartTime] = useState(null);
  const [hrLog, setHrLog] = useState([]);
  const [sessionStats, setSessionStats] = useState({ duration: 0, avgHr: 0 });
  const [savedSessions, setSavedSessions] = useState([]);
  const [showHistory, setShowHistory] = useState(false);

  const managerRef = useRef(null);
  const sessionTimerRef = useRef(null);
  const recordingRef = useRef(false);
  const startTimeRef = useRef(null);
  const hrLogRef = useRef([]);
  const hrRef = useRef(null);

  const handleHrUpdate = (newHr) => {
    setHr(newHr);
    hrRef.current = newHr;
    if (recordingRef.current) {
      const entry = { time: Date.now(), hr: newHr };
      hrLogRef.current = [...hrLogRef.current, entry];
      setHrLog(hrLogRef.current);
    }
  };

  // Load persisted sessions on mount
  useEffect(() => {
    AsyncStorage.getItem('sessions')
      .then(data => { if (data) setSavedSessions(JSON.parse(data)); })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (DEV_MODE) {
      const interval = startMockHR(handleHrUpdate);
      setConnected(true);
      return () => clearInterval(interval);
    } else {
      managerRef.current = new BleManager();
      return () => managerRef.current?.destroy();
    }
  }, []);

  // Session timer — starts/stops with recording state
  useEffect(() => {
    if (recording) {
      sessionTimerRef.current = setInterval(() => {
        const elapsed = Math.floor((Date.now() - startTimeRef.current) / 1000);
        const log = hrLogRef.current;
        const avg =
          log.length > 0
            ? Math.round(log.reduce((sum, e) => sum + e.hr, 0) / log.length)
            : 0;
        setSessionStats({ duration: elapsed, avgHr: avg });

        // Update lock-screen / foreground service notification
        if (Platform.OS === 'android') {
          const currentHr = hrRef.current;
          const zoneInfo = currentHr !== null ? getZone(currentHr) : null;
          const mm = Math.floor(elapsed / 60).toString().padStart(2, '0');
          const ss = (elapsed % 60).toString().padStart(2, '0');
          VIForegroundService.getInstance().updateNotification({
            taskName: 'HeartMonitor',
            taskTitle: 'Heart Monitor Active',
            taskDesc: `${zoneInfo ? zoneInfo.label : 'No Signal'}  \u2764 ${currentHr ?? '--'} bpm  \u23F1 ${mm}:${ss}  Avg ${avg > 0 ? avg : '--'}`,
            taskIcon: { name: 'ic_launcher', type: 'mipmap' },
            color: zoneInfo ? zoneInfo.color : '#444444',
          });
        }
      }, 1000);
    } else {
      clearInterval(sessionTimerRef.current);
    }
    return () => clearInterval(sessionTimerRef.current);
  }, [recording]);

  const handleScan = () => {
    if (!managerRef.current || scanning) return;
    setScanning(true);
    managerRef.current.startDeviceScan(
      [HR_SERVICE_UUID],
      null,
      (error, device) => {
        if (error) {
          setScanning(false);
          return;
        }
        managerRef.current.stopDeviceScan();
        setScanning(false);
        device
          .connect()
          .then(d => d.discoverAllServicesAndCharacteristics())
          .then(d => {
            setConnected(true);
            d.monitorCharacteristicForService(
              HR_SERVICE_UUID,
              HR_CHARACTERISTIC_UUID,
              (err, characteristic) => {
                if (err || !characteristic?.value) return;
                const bytes = atob(characteristic.value)
                  .split('')
                  .map(c => c.charCodeAt(0));
                const hrValue =
                  (bytes[0] & 0x01) === 0
                    ? bytes[1]
                    : bytes[1] | (bytes[2] << 8);
                handleHrUpdate(hrValue);
              }
            );
          })
          .catch(() => setConnected(false));
      }
    );
  };

  const startRecording = async () => {
    const now = Date.now();
    hrLogRef.current = [];
    startTimeRef.current = now;
    recordingRef.current = true;
    setHrLog([]);
    setStartTime(now);
    setSessionStats({ duration: 0, avgHr: 0 });
    setRecording(true);

    if (Platform.OS === 'android') {
      const currentHr = hrRef.current;
      const zoneInfo = currentHr !== null ? getZone(currentHr) : null;
      try {
        await VIForegroundService.getInstance().startService({
          taskName: 'HeartMonitor',
          taskTitle: 'Heart Monitor Active',
          taskDesc: `${zoneInfo ? zoneInfo.label : 'No Signal'}  \u2764 ${currentHr ?? '--'} bpm  \u23F1 00:00  Avg --`,
          taskIcon: { name: 'ic_launcher', type: 'mipmap' },
          color: zoneInfo ? zoneInfo.color : '#444444',
        });
      } catch (_) {}
    }
  };

  const stopRecording = async () => {
    recordingRef.current = false;
    setRecording(false);

    if (Platform.OS === 'android') {
      try { VIForegroundService.getInstance().stopService(); } catch (_) {}
    }

    const log = hrLogRef.current;
    if (log.length === 0) return;

    const session = {
      id: startTimeRef.current,
      date: new Date(startTimeRef.current).toISOString(),
      duration: Math.floor((Date.now() - startTimeRef.current) / 1000),
      avgHr: Math.round(log.reduce((s, e) => s + e.hr, 0) / log.length),
      minHr: Math.min(...log.map(e => e.hr)),
      maxHr: Math.max(...log.map(e => e.hr)),
      hrLog: log,
    };

    const updated = [session, ...savedSessions];
    setSavedSessions(updated);
    try {
      await AsyncStorage.setItem('sessions', JSON.stringify(updated));
    } catch (_) {}
  };

  const deleteSession = async (id) => {
    const updated = savedSessions.filter(s => s.id !== id);
    setSavedSessions(updated);
    try {
      await AsyncStorage.setItem('sessions', JSON.stringify(updated));
    } catch (_) {}
  };

  const formatTime = (seconds) => {
    const m = Math.floor(seconds / 60).toString().padStart(2, '0');
    const s = (seconds % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  const zone = hr !== null ? getZone(hr) : null;
  const circleColor = zone ? zone.color : '#444444';

  return (
    <SafeAreaProvider>
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor="#111128" />
      {/* History Modal */}
      <Modal visible={showHistory} animationType="slide" transparent onRequestClose={() => setShowHistory(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Past Sessions</Text>
              <TouchableOpacity onPress={() => setShowHistory(false)}>
                <Text style={styles.modalClose}>✕</Text>
              </TouchableOpacity>
            </View>
            <ScrollView contentContainerStyle={styles.modalScroll}>
              {savedSessions.length === 0 ? (
                <Text style={styles.emptyText}>No sessions recorded yet.</Text>
              ) : (
                savedSessions.map(session => {
                  const zone = getZone(session.avgHr);
                  const m = Math.floor(session.duration / 60).toString().padStart(2, '0');
                  const s = (session.duration % 60).toString().padStart(2, '0');
                  const dateStr = new Date(session.date).toLocaleString([], {
                    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
                  });
                  return (
                    <View key={session.id} style={[styles.sessionCard, { borderLeftColor: zone.color }]}>
                      <View style={styles.sessionCardTop}>
                        <Text style={styles.sessionDate}>{dateStr}</Text>
                        <TouchableOpacity onPress={() => deleteSession(session.id)}>
                          <Text style={styles.deleteText}>✕</Text>
                        </TouchableOpacity>
                      </View>
                      <View style={styles.sessionStats}>
                        <View style={styles.sessionStat}>
                          <Text style={styles.sessionStatValue}>{`${m}:${s}`}</Text>
                          <Text style={styles.sessionStatLabel}>Duration</Text>
                        </View>
                        <View style={styles.sessionStat}>
                          <Text style={[styles.sessionStatValue, { color: zone.color }]}>{session.avgHr}</Text>
                          <Text style={styles.sessionStatLabel}>Avg BPM</Text>
                        </View>
                        <View style={styles.sessionStat}>
                          <Text style={styles.sessionStatValue}>{session.minHr}</Text>
                          <Text style={styles.sessionStatLabel}>Min</Text>
                        </View>
                        <View style={styles.sessionStat}>
                          <Text style={styles.sessionStatValue}>{session.maxHr}</Text>
                          <Text style={styles.sessionStatLabel}>Max</Text>
                        </View>
                      </View>
                      <Text style={[styles.sessionZone, { color: zone.color }]}>{zone.label}</Text>
                    </View>
                  );
                })
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Top — connection status */}
      <View style={styles.header}>
        <View style={styles.headerRow}>
          <View style={[styles.statusPill, connected ? styles.pillConnected : styles.pillDisconnected]}>
            <Text style={styles.statusText}>
              {connected ? '● Connected' : '○ Disconnected'}
            </Text>
          </View>
          <TouchableOpacity style={styles.historyButton} onPress={() => setShowHistory(true)}>
            <Text style={styles.historyButtonText}>
              {savedSessions.length > 0 ? `History (${savedSessions.length})` : 'History'}
            </Text>
          </TouchableOpacity>
        </View>
        {!connected && !DEV_MODE && (
          <TouchableOpacity
            style={[styles.scanButton, scanning && styles.buttonDisabled]}
            onPress={handleScan}
            disabled={scanning}
          >
            <Text style={styles.scanButtonText}>
              {scanning ? 'Scanning…' : 'Scan for Device'}
            </Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Middle — HR display */}
      <View style={styles.middleSection}>
        <View style={styles.circleWrapper}>
          {/* Seamless SVG radial gradient glow */}
          <Svg width={320} height={320} style={StyleSheet.absoluteFill}>
            <Defs>
              <RadialGradient id="glow" cx="50%" cy="50%" r="50%">
                <Stop offset="0%" stopColor={circleColor} stopOpacity="0.35" />
                <Stop offset="45%" stopColor={circleColor} stopOpacity="0.15" />
                <Stop offset="70%" stopColor={circleColor} stopOpacity="0.05" />
                <Stop offset="100%" stopColor={circleColor} stopOpacity="0" />
              </RadialGradient>
            </Defs>
            <SvgCircle cx="160" cy="160" r="160" fill="url(#glow)" />
          </Svg>
          <View style={[styles.circle, { borderColor: circleColor }]}>
            <Text style={[styles.hrNumber, hr === null && styles.hrNull]}>
              {hr !== null ? String(hr) : '--'}
            </Text>
            <Text style={styles.bpmLabel}>BPM</Text>
          </View>
        </View>
        <Text style={[styles.zoneLabel, { color: zone ? zone.color : '#666666' }]}>
          {zone ? zone.label : 'No Signal'}
        </Text>
      </View>

      {/* Bottom — session controls */}
      <View style={styles.bottomSection}>
        {recording ? (
          <>
            <View style={styles.statsCard}>
              <View style={styles.sessionStat}>
                <Text style={styles.statValue}>{formatTime(sessionStats.duration)}</Text>
                <Text style={styles.statLabel}>Elapsed</Text>
              </View>
              <View style={styles.statDivider} />
              <View style={styles.sessionStat}>
                <Text style={[styles.statValue, { color: zone ? zone.color : '#ffffff' }]}>
                  {sessionStats.avgHr > 0 ? sessionStats.avgHr : '--'}
                </Text>
                <Text style={styles.statLabel}>Avg BPM</Text>
              </View>
            </View>
            <TouchableOpacity style={styles.stopButton} onPress={stopRecording}>
              <Text style={styles.buttonText}>Stop Session</Text>
            </TouchableOpacity>
          </>
        ) : (
          <TouchableOpacity
            style={[styles.startButton, !connected && styles.buttonDisabled]}
            onPress={startRecording}
            disabled={!connected}
          >
            <Text style={styles.buttonText}>Start Session</Text>
          </TouchableOpacity>
        )}
      </View>
    </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0d0d1a',
  },

  // Header
  header: {
    backgroundColor: '#111128',
    paddingTop: 14,
    paddingBottom: 14,
    paddingHorizontal: 20,
    borderBottomWidth: 1,
    borderBottomColor: '#1e1e3a',
    gap: 10,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  statusPill: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 20,
    borderWidth: 1,
  },
  pillConnected: {
    backgroundColor: '#0d2b0d',
    borderColor: '#1a5c1a',
  },
  pillDisconnected: {
    backgroundColor: '#1e1e30',
    borderColor: '#2e2e50',
  },
  statusText: {
    color: '#ffffff',
    fontSize: 13,
  },
  scanButton: {
    backgroundColor: '#1a1a40',
    paddingVertical: 11,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#5555cc',
    alignItems: 'center',
  },
  scanButtonText: {
    color: '#9999ff',
    fontWeight: 'bold',
    fontSize: 14,
  },

  // Middle section
  middleSection: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 20,
  },
  circleWrapper: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 320,
    height: 320,
  },
  circle: {
    width: 220,
    height: 220,
    borderRadius: 110,
    borderWidth: 4,
    backgroundColor: '#111128',
    alignItems: 'center',
    justifyContent: 'center',
  },
  hrNumber: {
    fontSize: 80,
    fontWeight: 'bold',
    color: '#ffffff',
    lineHeight: 88,
  },
  hrNull: {
    color: '#444466',
  },
  bpmLabel: {
    fontSize: 13,
    color: '#555577',
    letterSpacing: 3,
    fontWeight: '700',
  },
  zoneLabel: {
    fontSize: 15,
    fontWeight: '700',
    letterSpacing: 1.5,
    textTransform: 'uppercase',
  },

  // Bottom section
  bottomSection: {
    backgroundColor: '#111128',
    borderTopWidth: 1,
    borderTopColor: '#1e1e3a',
    padding: 24,
    gap: 12,
  },
  statsCard: {
    backgroundColor: '#1a1a35',
    borderRadius: 14,
    paddingVertical: 16,
    paddingHorizontal: 24,
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#2a2a50',
  },
  statDivider: {
    width: 1,
    height: 40,
    backgroundColor: '#2a2a50',
  },
  statValue: {
    color: '#ffffff',
    fontSize: 26,
    fontWeight: 'bold',
    textAlign: 'center',
  },
  statLabel: {
    color: '#555577',
    fontSize: 11,
    textTransform: 'uppercase',
    letterSpacing: 1,
    textAlign: 'center',
    marginTop: 2,
  },
  startButton: {
    backgroundColor: '#14532d',
    paddingVertical: 16,
    borderRadius: 14,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#16a34a',
  },
  stopButton: {
    backgroundColor: '#450a0a',
    paddingVertical: 16,
    borderRadius: 14,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#dc2626',
  },
  buttonDisabled: {
    opacity: 0.35,
  },
  buttonText: {
    color: '#ffffff',
    fontSize: 16,
    fontWeight: 'bold',
    letterSpacing: 0.5,
  },

  // History button
  historyButton: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: '#1a1a35',
    borderWidth: 1,
    borderColor: '#2e2e55',
  },
  historyButtonText: {
    color: '#7777bb',
    fontSize: 12,
    fontWeight: '600',
  },

  // History modal
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.75)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    backgroundColor: '#0f0f22',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: '80%',
    paddingBottom: 32,
    borderTopWidth: 1,
    borderTopColor: '#1e1e3a',
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 20,
    borderBottomWidth: 1,
    borderBottomColor: '#1e1e3a',
  },
  modalTitle: {
    color: '#ffffff',
    fontSize: 18,
    fontWeight: 'bold',
  },
  modalClose: {
    color: '#555577',
    fontSize: 18,
    paddingHorizontal: 4,
  },
  modalScroll: {
    padding: 16,
    gap: 12,
  },
  emptyText: {
    color: '#333355',
    textAlign: 'center',
    marginTop: 32,
    fontSize: 15,
  },
  sessionCard: {
    backgroundColor: '#1a1a35',
    borderRadius: 14,
    padding: 16,
    borderLeftWidth: 4,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#2a2a4a',
  },
  sessionCardTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  sessionDate: {
    color: '#7777aa',
    fontSize: 13,
  },
  deleteText: {
    color: '#444466',
    fontSize: 14,
  },
  sessionStats: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  sessionStat: {
    alignItems: 'center',
  },
  sessionStatValue: {
    color: '#ffffff',
    fontSize: 20,
    fontWeight: 'bold',
  },
  sessionStatLabel: {
    color: '#555577',
    fontSize: 11,
    marginTop: 2,
  },
  sessionZone: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
});
