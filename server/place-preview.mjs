import { brickColors } from "./brick-colors.mjs";

const partTypes = new Set(["Part", "WedgePart", "CornerWedgePart", "SpawnLocation", "Seat", "VehicleSeat"]);
const partShapes = ["ball", "block", "cylinder", "wedge", "cornerWedge"];

function isVector(value, length) {
  return Array.isArray(value) && value.length === length && value.every(Number.isFinite);
}

export async function readPlacePreview(buffer) {
  const { parseBuffer } = await import("./gameserver/rbx-binary.mjs");
  const { result } = parseBuffer(buffer);
  const workspace = result.find((instance) => instance.ClassName === "Workspace");
  if (!workspace) throw new Error("This file has no Workspace.");

  const parts = [];
  const pending = [...workspace.Children];
  const seen = new Set();

  while (pending.length) {
    const instance = pending.pop();
    if (seen.has(instance)) continue;
    seen.add(instance);
    for (const child of instance.Children) pending.push(child);
    if (!partTypes.has(instance.ClassName)) continue;

    const size = instance.Size ?? instance.size;
    const transform = instance.CFrame;
    const opacity = 1 - (instance.Transparency ?? 0);
    if (!isVector(size, 3) || size.some((value) => value <= 0) ||
        !isVector(transform, 12) || !Number.isFinite(opacity) || opacity <= 0) continue;

    const color = instance.Color3uint8 ?? instance.Color;
    let shape = partShapes[instance.Shape ?? instance.shape] ?? "block";
    if (instance.ClassName === "WedgePart") shape = "wedge";
    if (instance.ClassName === "CornerWedgePart") shape = "cornerWedge";

    const cylinderMesh = instance.Children.find((child) => child.ClassName === "CylinderMesh");
    parts.push({
      size,
      transform,
      color: isVector(color, 3) ? color : (brickColors[instance.BrickColor] ?? brickColors[194]),
      opacity: Math.min(opacity, 1),
      shape: shape === "block" && cylinderMesh ? "verticalCylinder" : shape
    });
  }

  if (!parts.length) throw new Error("This place has no supported visible geometry.");
  return { parts };
}
