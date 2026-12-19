import type { OperatorConfig, OperatorMechanics, ParamSpec } from './types.ts';
import { eyjafjalla } from './amgoat.ts';
import { amiya3 } from './amiya3.ts';
import { logos } from './logos.ts';
import { clemencia, CLEMNT_PARAMS } from './clemnt.ts';
import { blaze2 } from './blaze2.ts';
import { whitw2, WHITW2_PARAMS } from './whitw2.ts';
import { enya } from './sbell2.ts';
import { pramanix } from './slbell.ts';
import { mon3tr } from './monstr.ts';
import { cetsyr } from './cetsyr.ts';
import { acrbot } from './acrbot.ts';
import { oxi, OXI_PARAMS } from './oxi.ts';
import { skadi2, SKADI2_PARAMS } from './skadi2.ts';
import { chen3, CHEN3_PARAMS } from './chen3.ts';
import { oblvns } from './oblvns.ts';
import { wisdel, wisdelParams } from './wisdel.ts';
import { angel2, ANGEL2_PARAMS } from './angel2.ts';
import { snhunt } from './snhunt.ts';
import { archetto } from './archet.ts';
import { heyak } from './heyak.ts';
import { svash2 } from './svash2.ts';
import { demkni } from './demkni.ts';
import { lisa } from './lisa.ts';
import { bison } from './bison.ts';
import { branch } from './branch.ts';
import { cammou } from './cammou.ts';
import { chnut } from './chnut.ts';
import { estell } from './estell.ts';
import { frncat } from './frncat.ts';
import { frostl } from './frostl.ts';
import { ghost } from './ghost.ts';
import { indigo } from './indigo.ts';
import { jaksel } from './jaksel.ts';
import { leto } from './leto.ts';
import { meteo } from './meteo.ts';
import { quercu } from './quercu.ts';
import { skgoat } from './skgoat.ts';
import { swllow } from './swllow.ts';
import { varkis } from './varkis.ts';
import { whitew } from './whitew.ts';
import { wildmn } from './wildmn.ts';
import { yak } from './yak.ts';
import { aosta } from './aosta.ts';
import { astesi } from './astesi.ts';
import { bluep } from './bluep.ts';
import { bubble } from './bubble.ts';
import { christ } from './christ.ts';
import { ctrail } from './ctrail.ts';
import { cuttle } from './cuttle.ts';
import { glassb } from './glassb.ts';
import { gravel } from './gravel.ts';
import { greyy2 } from './greyy2.ts';
import { halo } from './halo.ts';
import { harold } from './harold.ts';
import { ju } from './ju.ts';
import { kaitou } from './kaitou.ts';
import { liesel } from './liesel.ts';
import { mitm } from './mitm.ts';
import { papyrs } from './papyrs.ts';
import { podego } from './podego.ts';
import { rosesa } from './rosesa.ts';
import { sidero } from './sidero.ts';
import { snakek } from './snakek.ts';
import { tinman } from './tinman.ts';
import { tocka, TOCKA_PARAMS } from './tocka.ts';
import { mlynar, MLYNAR_PARAMS } from './mlynar.ts';
import { morphs, MORPHS_PARAMS } from './morphs.ts';
import { utage } from './utage.ts';
import { highmo } from './highmo.ts';
import { malist } from './malist.ts';
import { buildr } from './buildr.ts';
import { ethan } from './ethan.ts';
import { cathy } from './cathy.ts';
import { billro } from './billro.ts';
import { fang2 } from './fang2.ts';
import { kichi } from './kichi.ts';
import { alga } from './alga.ts';
import { vulpis } from './vulpis.ts';
import { skadi } from './skadi.ts';
import { hbound } from './hbound.ts';
import { aurora } from './aurora.ts';
import { udflow } from './udflow.ts';
import { kjera } from './kjera.ts';
import { pianst } from './pianst.ts';
import { swire } from './swire.ts';
import { aglina } from './aglina.ts';
import { bldsk, BLDSK_PARAMS } from './bldsk.ts';
import { pallas, PALLAS_PARAMS } from './pallas.ts';
import { zumama } from './zumama.ts';
import { mizuki } from './mizuki.ts';
import { fartth } from './fartth.ts';
import { helage, HELAGE_PARAMS } from './helage.ts';
import { f12yin } from './f12yin.ts';
import { thorns } from './thorns.ts';
import { closur } from './closur.ts';
import { bgsnow } from './bgsnow.ts';
import { ulpia, ULPIA_PARAMS } from './ulpia.ts';
import { gnosis } from './gnosis.ts';
import { blkkgt } from './blkkgt.ts';
import { qiubai } from './qiubai.ts';
import { vvana } from './vvana.ts';
import { demetr, DEMETR_PARAMS } from './demetr.ts';
import { judge, JUDGE_PARAMS } from './judge.ts';
import { etlchi } from './etlchi.ts';
import { pepe } from './pepe.ts';
import { headb2 } from './headb2.ts';
import { irene, IRENE_PARAMS } from './irene.ts';
import { brigid, BRIGID_PARAMS } from './brigid.ts';
import { surtr } from './surtr.ts';
import { lemuen, LEMUEN_PARAMS } from './lemuen.ts';
import { pasngr, PASNGR_PARAMS } from './pasngr.ts';
import { taraxa } from './taraxa.ts';
import { turdus } from './turdus.ts';
import { cgbird } from './cgbird.ts';
import { lumen } from './lumen.ts';
import { agoat2 } from './agoat2.ts';
import { robrta } from './robrta.ts';
import { slent2 } from './slent2.ts';
import { genericKitMechanics } from './generic.ts';

/** 干员 short id → 专属模型工厂。新增干员只加自己的文件并在这里注册。 */
export const kitAttackModels: Readonly<Record<string, (cfg: OperatorConfig) => OperatorMechanics>> = {
  blkkgt, qiubai, vvana, demetr, judge, etlchi,
  pepe, headb2, irene, brigid, surtr, lemuen, pasngr,
  amgoat: eyjafjalla,
  amiya3,
  logos,
  clemnt: clemencia,
  blaze2,
  whitw2,
  sbell2: enya,
  slbell: pramanix,
  monstr: mon3tr,
  cetsyr,
  acrbot,
  oxi,
  skadi2,
  chen3,
  snhunt,
  archet: archetto,
  heyak,
  oblvns,
  wisdel,
  angel2,
  svash2,
  demkni,
  lisa,
  bison,
  branch,
  cammou,
  chnut,
  estell,
  frncat,
  frostl,
  ghost,
  indigo,
  jaksel,
  leto,
  meteo,
  quercu,
  skgoat,
  swllow,
  varkis,
  whitew,
  wildmn,
  yak,
  aosta,
  astesi,
  bluep,
  bubble,
  christ,
  ctrail,
  cuttle,
  glassb,
  gravel,
  greyy2,
  halo,
  harold,
  ju,
  kaitou,
  liesel,
  mitm,
  papyrs,
  podego,
  rosesa,
  sidero,
  snakek,
  tinman,
  tocka,
  mlynar,
  morphs,
  utage,
  highmo,
  malist,
  buildr,
  ethan,
  cathy,
  billro,
  fang2,
  kichi,
  alga,
  vulpis,
  skadi,
  hbound,
  aurora,
  udflow,
  kjera,
  pianst,
  swire,
  aglina,
  bldsk,
  pallas,
  zumama,
  mizuki,
  fartth,
  helage,
  f12yin,
  thorns,
  closur,
  bgsnow,
  ulpia,
  gnosis,
  taraxa,
  turdus,
  cgbird,
  lumen,
  agoat2,
  robrta,
  slent2,
};

export const hasKitMechanics = (short: string): boolean => Object.hasOwn(kitAttackModels, short);

export const kitMechanicsFor = (short: string): ((cfg: OperatorConfig) => OperatorMechanics) =>
  kitAttackModels[short] ?? genericKitMechanics;

/**
 * 干员的可调建模参数声明（UI 用）。只列有可调项的干员。
 *
 * 之所以单独一张表而不是从工厂里取：工厂需要 `OperatorConfig`，
 * 而 UI 在还没有配装时就要把输入框画出来。
 */
const kitParamSpecs: Readonly<Record<string, (stage: number) => readonly ParamSpec[]>> = {
  clemnt: () => CLEMNT_PARAMS,
  whitw2: () => WHITW2_PARAMS,
  chen3: () => CHEN3_PARAMS,
  oxi: () => OXI_PARAMS,
  mlynar: () => MLYNAR_PARAMS,
  morphs: () => MORPHS_PARAMS,
  wisdel: wisdelParams,
  angel2: () => ANGEL2_PARAMS,
  bldsk: () => BLDSK_PARAMS,
  pallas: () => PALLAS_PARAMS,
  helage: () => HELAGE_PARAMS,
  ulpia: () => ULPIA_PARAMS,
  judge: () => JUDGE_PARAMS,
  demetr: () => DEMETR_PARAMS,
  tocka: () => TOCKA_PARAMS,
  irene: () => IRENE_PARAMS,
  brigid: () => BRIGID_PARAMS,
  skadi2: () => SKADI2_PARAMS,
  lemuen: () => LEMUEN_PARAMS,
  pasngr: () => PASNGR_PARAMS,
};

export const kitParamsFor = (short: string, stage: number): readonly ParamSpec[] => kitParamSpecs[short]?.(stage) ?? [];
