import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseOperator, editMember, supportTiers } from '../src/lineup.ts';
import { emptyMember } from '../src/state/draft.ts';

for (const id of ['char_4182_oblvns', 'char_1050_chen3', 'char_4152_morphs', 'char_1041_angel2', 'char_1035_wisdel']) {
  test(`${id} 外援等阶与精锐模组联动`, () => {
    assert.deepEqual(supportTiers(id), [5, 6]);
    const member = chooseOperator(emptyMember(), id, 'golden');
    const fifth = editMember(member, { tier: 5 });
    assert.equal(fifth.moduleStage, 1);
    const normal = editMember(fifth, { state: 'normal' });
    assert.equal(normal.moduleStage, 0);
    const sixth = editMember(normal, { tier: 6 });
    assert.equal(sixth.moduleStage, 0);
    assert.equal(editMember(sixth, { state: 'golden' }).moduleStage, 3);
  });
}

test('普通棋子和空位没有外援等阶按钮', () => {
  assert.equal(supportTiers('char_4133_logos'), undefined);
  assert.equal(supportTiers(null), undefined);
});
