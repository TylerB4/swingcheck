import { FilesetResolver, PoseLandmarker, type NormalizedLandmark } from "@mediapipe/tasks-vision";

export type PoseModel = "lite" | "full" | "heavy";
export type Landmarks = NormalizedLandmark[];

const base = import.meta.env.BASE_URL;

export async function createPoseLandmarker(model: PoseModel): Promise<{ landmarker: PoseLandmarker; delegate: string }> {
  const fileset = await FilesetResolver.forVisionTasks(`${base}mediapipe/wasm`);
  const modelAssetPath = `${base}models/pose_landmarker_${model}.task`;
  for (const delegate of ["GPU", "CPU"] as const) {
    try {
      const landmarker = await PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath, delegate },
        runningMode: "VIDEO",
        numPoses: 1,
      });
      return { landmarker, delegate };
    } catch (err) {
      if (delegate === "CPU") throw err;
      console.warn("GPU delegate failed, falling back to CPU", err);
    }
  }
  throw new Error("unreachable");
}
