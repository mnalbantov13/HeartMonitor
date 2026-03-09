
export const getZone = (hr) => {
  if (hr < 135) return { label: 'Zone 1',              color: '#9E9E9E', zone: 1 };
  if (hr < 154 ) return { label: 'Zone 2 · Easy',     color: '#4CAF50', zone: 2 };
  if (hr < 168) return { label: 'Zone 3 · Aerobic',  color: '#2196F3', zone: 3 };
  if (hr < 181) return { label: 'Zone 4 · Threshold',color: '#FF9800', zone: 4 };
  return           { label: 'Zone 5 · VO2 Max',            color: '#F44336', zone: 5 };
};