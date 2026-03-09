export const startMockHR = (onHeartRate) => {
  let hr = 70;
  return setInterval(() => {
    hr += Math.floor(Math.random() * 5) - 1;
    hr = Math.max(60, Math.min(185, hr));
    onHeartRate(hr);
  }, 1000);
};