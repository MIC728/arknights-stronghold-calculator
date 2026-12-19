// Full end-to-end backend call, including probe, replay, skill details and peaks.
import { calculateTeamWithPeaks } from '../src/index.ts';
import { input } from './swift-fixture.mjs';

for (const hp of [1e9, 800000, 200000]) {
  const settings = { ...input, includeSkillRounds: true,
    scenario: { ...input.scenario, target: { ...input.scenario.target, hp } } };
  const modes = ['off', 'low', 'medium', 'high'];
  const times = new Map(modes.map(mode => [mode, []]));
  const samples = new Map();
  for (let i = 0; i <= 5; i++) {
    for (let j = 0; j < modes.length; j++) {
      const sampling = modes[(i + j) % modes.length];
      const start = performance.now();
      const { reports } = calculateTeamWithPeaks({ ...settings, sampling }, [5, 10, 15]);
      if (i) times.get(sampling).push(Math.round(performance.now() - start));
      samples.set(sampling, reports.get('chen3').sampling?.samples ?? 0);
    }
  }
  for (const [mode, xs] of times) console.log({ hp, mode, samples: samples.get(mode), medianMs: xs.sort((a,b) => a-b)[2] });
}
