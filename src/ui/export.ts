import type { RunLog } from '../sim/run';

/** 走行記録を CSV にする（1行=1フレーム、約30Hz） */
export function toCsv(log: RunLog): string {
  const head = ['t_s', 'own_y_m', 'speed_kmh', 'brake_pct', 'lanes', 'env', 'ambulance_intersection', 'amb_x_m', 'amb_y_m',
    'path_kind', 'distance_m', 'siren_out_960_db', 'siren_out_770_db', 'siren_in_960_db', 'siren_in_770_db', 'occlusion_db', 'tl_db',
    'main_in_960_db', 'reflections', 'refl1_in_960_db', 'noise_band_db', 'noise_total_dbA', 'received_960_db', 'received_770_db', 'noise_960_band_db', 'noise_770_band_db', 'effective_frequency_hz', 'estimated_snr_db', 'siren_reference_db_spl', 'driving_noise_correction_db', 'insulation_correction_db', 'insulation_slope_db_oct', 'tone_style'];
  const n = (x: number | undefined | null, d = 2) => (x === undefined || x === null || !isFinite(x) ? '' : x.toFixed(d));
  const lines = [head.join(',')];
  for (const f of log.frames) {
    const p = f.path;
    lines.push([n(f.t, 3), n(f.y), n(f.v * 3.6), n(f.brake * 100, 0), f.lanes, f.env, f.ambIdx, n(f.amb?.x), n(f.amb?.y),
      p?.kind ?? '', n(p?.directDistance), n(p?.outHigh), n(p?.outLow), n(p?.inHigh), n(p?.inLow), n(p?.occlusionDb), n(p?.tlDb),
      n(p?.mainInHigh), p ? (p.reflections?.length ?? 0) : '', n(p?.reflections?.[0]?.inHigh), n(f.noiseBand), n(f.noiseTotal), n(f.sirenHigh), n(f.sirenLow), n(f.noiseHigh), n(f.noiseLow), n(f.frequency), n(f.snr), log.settings.sirenLevelDb, log.settings.drivingNoiseDb, log.settings.insulationDb, log.settings.insulationSlope, log.settings.toneStyle].join(','));
  }
  return lines.join('\n');
}
