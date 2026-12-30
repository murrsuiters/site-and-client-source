local p=workspace:WaitForChild("LatePart",30)
print("[late] added",p and p:GetFullName(),p and p.Size)
if p then p.AncestryChanged:Wait() print("[late] now",p:GetFullName(),workspace:FindFirstChild("LatePart")) end
