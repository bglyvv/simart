/* Arm skin weights for the guide robot, rewritten at load time.
 *
 * robot.glb's weights were assigned by world height in the rest pose: the
 * elbow and the wrist blend across horizontal bands. The arms hang slanted
 * outward, so those bands cut across the arm at an angle, and they were wide
 * enough to catch the edges of the white shells. When an arm bends (the
 * wave's forearm is raised ~118°), the forearm shell's top edge was dragged
 * along with the upper arm and its wrist edge with the hand: a smeared elbow
 * and a jagged, torn wrist.
 *
 * Here every arm vertex is measured along the bone instead, across planes
 * perpendicular to it (the elbow's plane is the bisector of the upper arm and
 * the forearm), and the blend is kept off the white shells:
 *   - elbow: across the black elbow, from the upper arm shell's lower edge
 *     to the forearm shell's top edge;
 *   - wrist: from the forearm shell's end to the hand's white cuff.
 * The bands were picked by comparing close-up renders of the sharpest bends
 * (wave, think) from several angles: narrower or shifted bands either tore a
 * shell edge or fanned the black joint out into a flap.
 * The bands were measured from the texture colour of the vertices along each
 * bone (white shell vs black joint), so the forearm shell and the hand move
 * rigidly with their own bone.
 * Only vertices weighted entirely to one arm's three bones are touched, so
 * the shoulder's blend with the chest stays as it was. Both arms get the same
 * treatment (the rig is symmetric). The legs bend little and are left as is.
 */
import { Matrix4, Vector3, type SkinnedMesh } from 'three';

/** Distances along the bone, metres from the joint (+ = toward the hand). */
const ELBOW_BAND: [number, number] = [-0.05, 0];
const WRIST_BAND: [number, number] = [0.004, 0.018];

function smooth(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export function refineArmWeights(mesh: SkinnedMesh, elbowBand = ELBOW_BAND, wristBand = WRIST_BAND): void {
  const { skeleton, geometry } = mesh;
  const pos = geometry.getAttribute('position');
  const idx = geometry.getAttribute('skinIndex');
  const wgt = geometry.getAttribute('skinWeight');
  if (!pos || !idx || !wgt) return;

  const jointIndex = (name: string) => skeleton.bones.findIndex((b) => b.name === name);
  const jointPos = (i: number) => new Vector3().setFromMatrixPosition(new Matrix4().copy(skeleton.boneInverses[i]).invert());

  for (const side of ['L', 'R'] as const) {
    const iu = jointIndex(`${side}up`);
    const iF = jointIndex(`${side}fore`);
    const ih = jointIndex(`${side}hand`);
    if (iu < 0 || iF < 0 || ih < 0) continue;
    const shoulder = jointPos(iu);
    const elbow = jointPos(iF);
    const wrist = jointPos(ih);
    const upDir = elbow.clone().sub(shoulder).normalize();
    const foreDir = wrist.clone().sub(elbow).normalize();
    const elbowN = upDir.clone().add(foreDir).normalize();

    const p = new Vector3();
    for (let v = 0; v < pos.count; v++) {
      let arm = 0;
      for (let k = 0; k < 4; k++) {
        const j = idx.getComponent(v, k);
        if (j === iu || j === iF || j === ih) arm += wgt.getComponent(v, k);
      }
      if (arm < 0.999) continue;
      p.fromBufferAttribute(pos, v);
      const toFore = smooth(elbowBand[0], elbowBand[1], p.clone().sub(elbow).dot(elbowN));
      const toHand = smooth(wristBand[0], wristBand[1], p.clone().sub(wrist).dot(foreDir));
      const wUp = 1 - toFore;
      const wHand = toFore * toHand;
      const wFore = toFore - wHand;
      idx.setXYZW(v, iu, iF, ih, 0);
      wgt.setXYZW(v, wUp, wFore, wHand, 0);
    }
  }
  idx.needsUpdate = true;
  wgt.needsUpdate = true;
}
