--!nocheck
-- What a game's scripts find around them on this client: Roblox's data types,
-- the scheduler, signals, require. Instances are in the page (client/experimental/src/api.js,
-- script.js); Vector3 and CFrame are in host.cpp. Compiled by client/experimental/build.mjs.
-- (The types are the game server's: server/tools/luau-host/prelude.luau.)
local host, methods, id, inst, load, wire, hooks = __host, __methods, __id, __instance, __load, __wire, __hooks
local nativePrint = print
local v3 = Vector3.new
local index = host(0)
local OP, METHODS, ASYNC = index.ops, index.methods, index.async
local function num(x) return type(x) == "number" end
local fuzzy = function(a, b, eps) return math.abs(a - b) <= (eps or 1e-5) end

---------------------------------------------------------------------------
-- Enums: their items come from the page the first time a script names one.
local EI, ET = { __type = "EnumItem" }, { __type = "Enum" }
local enumTypes, enumByIndex = {}, {}
-- Deprecated item names that still work in Roblox (old games use them).
local ENUM_ALIASES = { RaycastFilterType = { Blacklist = "Exclude", Whitelist = "Include" } }
local function enumType(name)
	local t = enumTypes[name]
	if t == nil then
		local found = host(OP.enum, name)
		if not found then return nil end
		t = setmetatable({ __name = found.name, __index = found.index, __items = {}, __values = {}, __list = {} }, ET)
		for _, e in ipairs(found.items) do
			local item = setmetatable({ Name = e[1], Value = e[2], EnumType = t, __index = found.index }, EI)
			t.__items[e[1]] = item
			if not t.__values[e[2]] then t.__values[e[2]] = item; table.insert(t.__list, item) end
		end
		enumTypes[found.name], enumByIndex[found.index] = t, t
	end
	return t
end
local function enumItem(kind, value)
	local t = enumByIndex[kind] or enumTypes[kind] or enumType(kind)
	if not t then return nil end
	local item = rawget(t, "__values")[value]
	if not item then
		item = setmetatable({ Name = tostring(value), Value = value, EnumType = t, __index = rawget(t, "__index") }, EI)
		rawget(t, "__values")[value] = item
	end
	return item
end
local enumMethods = {
	GetEnumItems = function(t) return table.clone(rawget(t, "__list")) end,
	FromName = function(t, name) return rawget(t, "__items")[name] end,
	FromValue = function(t, value) return rawget(t, "__values")[value] end,
}
ET.__index = function(t, k)
	local item = rawget(t, "__items")[k]
	if item then return item end
	if enumMethods[k] then return enumMethods[k] end
	local alias = ENUM_ALIASES[rawget(t, "__name")]
	if alias and alias[k] then return rawget(t, "__items")[alias[k]] end
	error(tostring(k) .. " is not a valid member of \"Enum." .. rawget(t, "__name") .. "\"", 2)
end
ET.__tostring = function(t) return rawget(t, "__name") end
EI.__tostring = function(e) return "Enum." .. rawget(rawget(e, "EnumType"), "__name") .. "." .. rawget(e, "Name") end
EI.__index = function(e, k)
	if k == "IsA" then return function(self, name) return rawget(rawget(self, "EnumType"), "__name") == name end end
	error(tostring(k) .. " is not a valid member of \"" .. tostring(e) .. "\"", 2)
end
local EM = { __type = "Enums", __tostring = function() return "Enums" end }
EM.__index = function(_, name)
	if name == "GetEnums" then
		return function() local out = {} for _, n in ipairs(host(OP.enumNames)) do table.insert(out, enumType(n)) end return out end
	end
	return enumType(name) or error(tostring(name) .. " is not a valid member of \"Enum\"", 2)
end
local Enum = setmetatable({}, EM)

function Vector3.FromNormalId(n) return ({ [0] = v3(1, 0, 0), v3(0, 1, 0), v3(0, 0, 1), v3(-1, 0, 0), v3(0, -1, 0), v3(0, 0, -1) })[type(n) == "number" and n or n.Value] end
function Vector3.FromAxis(a) return ({ [0] = v3(1, 0, 0), v3(0, 1, 0), v3(0, 0, 1) })[type(a) == "number" and a or a.Value] end
Vector3.fromNormalId, Vector3.fromAxis = Vector3.FromNormalId, Vector3.FromAxis

local Color3, C3 = {}, { __type = "Color3" }
local function c3(r, g, b) return setmetatable({ r = r or 0, g = g or 0, b = b or 0 }, C3) end
Color3.new = c3
function Color3.fromRGB(r, g, b) return c3((r or 0) / 255, (g or 0) / 255, (b or 0) / 255) end
C3.__index = function(c, k)
	if k == "R" then return rawget(c, "r") end
	if k == "G" then return rawget(c, "g") end
	if k == "B" then return rawget(c, "b") end
	return nil
end
C3.__eq = function(a, b) return a.r == b.r and a.g == b.g and a.b == b.b end
C3.__tostring = function(c) return string.format("%g, %g, %g", c.r, c.g, c.b) end
local c3index = C3.__index
C3.__index = function(c, k)
	if k == "Lerp" or k == "lerp" then
		return function(a, b, t) return c3(a.r + (b.r - a.r) * t, a.g + (b.g - a.g) * t, a.b + (b.b - a.b) * t) end
	end
	if k == "ToHex" then
		return function(a) return string.format("%02x%02x%02x", math.round(a.r * 255), math.round(a.g * 255), math.round(a.b * 255)) end
	end
	return c3index(c, k)
end
function Color3.fromHex(hex)
	hex = hex:gsub("#", "")
	return Color3.fromRGB(tonumber(hex:sub(1, 2), 16), tonumber(hex:sub(3, 4), 16), tonumber(hex:sub(5, 6), 16))
end
function Color3.fromHSV(h, sat, v)
	local i = math.floor(h * 6)
	local f, p = h * 6 - i, v * (1 - sat)
	local q, t = v * (1 - f * sat), v * (1 - (1 - f) * sat)
	local r, g, b = table.unpack(({ { v, t, p }, { q, v, p }, { p, v, t }, { p, q, v }, { t, p, v }, { v, p, q } })[i % 6 + 1])
	return c3(r, g, b)
end

-- UDim / UDim2
local UDim, UDim2, UD, UD2 = {}, {}, {}, {}
local function udim(s, o) return setmetatable({ Scale = s or 0, Offset = o or 0 }, UD) end
UDim.new = udim
UD.__tostring = function(u) return string.format("%g, %g", u.Scale, u.Offset) end
UD.__eq = function(a, b) return a.Scale == b.Scale and a.Offset == b.Offset end
local function udim2(xs, xo, ys, yo)
	if type(xs) == "table" then return setmetatable({ X = xs, Y = xo }, UD2) end
	return setmetatable({ X = udim(xs, xo), Y = udim(ys, yo) }, UD2)
end
UDim2.new = udim2
function UDim2.fromScale(x, y) return udim2(x, 0, y, 0) end
function UDim2.fromOffset(x, y) return udim2(0, x, 0, y) end
UD2.__index = function(u, k)
	if k == "Width" then return rawget(u, "X") end
	if k == "Height" then return rawget(u, "Y") end
	return nil
end
UD2.__tostring = function(u) return string.format("{%g, %g}, {%g, %g}", u.X.Scale, u.X.Offset, u.Y.Scale, u.Y.Offset) end
UD2.__eq = function(a, b) return a.X == b.X and a.Y == b.Y end

-- Vector2
local Vector2, V2 = {}, {}
local function v2(x, y) return setmetatable({ X = x or 0, Y = y or 0 }, V2) end
Vector2.new = v2
do
	local function each(f) return function(v) return v2(f(v.X), f(v.Y)) end end
	local methods = {
		Dot = function(a, b) return a.X * b.X + a.Y * b.Y end,
		Cross = function(a, b) return a.X * b.Y - a.Y * b.X end,
		Lerp = function(a, b, t) return v2(a.X + (b.X - a.X) * t, a.Y + (b.Y - a.Y) * t) end,
		Min = function(a, ...) local x, y = a.X, a.Y; for _, b in ipairs({ ... }) do x, y = math.min(x, b.X), math.min(y, b.Y) end return v2(x, y) end,
		Max = function(a, ...) local x, y = a.X, a.Y; for _, b in ipairs({ ... }) do x, y = math.max(x, b.X), math.max(y, b.Y) end return v2(x, y) end,
		Abs = each(math.abs), Floor = each(math.floor), Ceil = each(math.ceil), Sign = each(math.sign),
		FuzzyEq = function(a, b, eps) return fuzzy(a.X, b.X, eps) and fuzzy(a.Y, b.Y, eps) end,
		Angle = function(a, b, signed)
			local angle = math.atan2(a.X * b.Y - a.Y * b.X, a.X * b.X + a.Y * b.Y)
			return signed and angle or math.abs(angle)
		end,
	}
	methods.lerp = methods.Lerp
	V2.__index = function(v, k)
		if k == "x" then return rawget(v, "X") end
		if k == "y" then return rawget(v, "Y") end
		if k == "Magnitude" or k == "magnitude" then return math.sqrt(v.X * v.X + v.Y * v.Y) end
		if k == "Unit" or k == "unit" then
			local m = math.sqrt(v.X * v.X + v.Y * v.Y)
			return m > 0 and v2(v.X / m, v.Y / m) or v2()
		end
		return methods[k]
	end
	V2.__add = function(a, b) return v2(a.X + b.X, a.Y + b.Y) end
	V2.__sub = function(a, b) return v2(a.X - b.X, a.Y - b.Y) end
	V2.__mul = function(a, b)
		if num(a) then return v2(a * b.X, a * b.Y) end
		if num(b) then return v2(a.X * b, a.Y * b) end
		return v2(a.X * b.X, a.Y * b.Y)
	end
	V2.__div = function(a, b)
		if num(b) then return v2(a.X / b, a.Y / b) end
		return v2(a.X / b.X, a.Y / b.Y)
	end
	V2.__idiv = function(a, b)
		if num(b) then return v2(a.X // b, a.Y // b) end
		return v2(a.X // b.X, a.Y // b.Y)
	end
	V2.__unm = function(a) return v2(-a.X, -a.Y) end
	V2.__eq = function(a, b) return a.X == b.X and a.Y == b.Y end
	V2.__tostring = function(v) return string.format("%g, %g", v.X, v.Y) end
	Vector2.zero, Vector2.one, Vector2.xAxis, Vector2.yAxis = v2(0, 0), v2(1, 1), v2(1, 0), v2(0, 1)
end

-- Vector2int16 / Vector3int16: whole numbers in -32768..32767.
local Vector2int16, Vector3int16, V2I, V3I = {}, {}, {}, {}
local function i16(x) x = math.floor(tonumber(x) or 0); return math.clamp(x, -32768, 32767) end
function Vector2int16.new(x, y) return setmetatable({ X = i16(x), Y = i16(y) }, V2I) end
function Vector3int16.new(x, y, z) return setmetatable({ X = i16(x), Y = i16(y), Z = i16(z) }, V3I) end
V2I.__add = function(a, b) return Vector2int16.new(a.X + b.X, a.Y + b.Y) end
V2I.__sub = function(a, b) return Vector2int16.new(a.X - b.X, a.Y - b.Y) end
V2I.__mul = function(a, b) return num(b) and Vector2int16.new(a.X * b, a.Y * b) or Vector2int16.new(a.X * b.X, a.Y * b.Y) end
V2I.__eq = function(a, b) return a.X == b.X and a.Y == b.Y end
V2I.__tostring = function(v) return v.X .. ", " .. v.Y end
V3I.__add = function(a, b) return Vector3int16.new(a.X + b.X, a.Y + b.Y, a.Z + b.Z) end
V3I.__sub = function(a, b) return Vector3int16.new(a.X - b.X, a.Y - b.Y, a.Z - b.Z) end
V3I.__mul = function(a, b) return num(b) and Vector3int16.new(a.X * b, a.Y * b, a.Z * b) or Vector3int16.new(a.X * b.X, a.Y * b.Y, a.Z * b.Z) end
V3I.__eq = function(a, b) return a.X == b.X and a.Y == b.Y and a.Z == b.Z end
V3I.__tostring = function(v) return v.X .. ", " .. v.Y .. ", " .. v.Z end

-- Color3: HSV.
do
	local base = C3.__index
	local function toHSV(c)
		local r, g, b = c.r, c.g, c.b
		local maxc, minc = math.max(r, g, b), math.min(r, g, b)
		local v, d = maxc, maxc - minc
		local s = maxc == 0 and 0 or d / maxc
		local h = 0
		if d > 0 then
			if maxc == r then h = (g - b) / d % 6 elseif maxc == g then h = (b - r) / d + 2 else h = (r - g) / d + 4 end
			h /= 6
		end
		return h, s, v
	end
	Color3.toHSV = toHSV
	C3.__index = function(c, k)
		if k == "ToHSV" then return toHSV end
		return base(c, k)
	end
end

-- UDim / UDim2: arithmetic and Lerp.
UD.__add = function(a, b) return udim(a.Scale + b.Scale, a.Offset + b.Offset) end
UD.__sub = function(a, b) return udim(a.Scale - b.Scale, a.Offset - b.Offset) end
UD.__unm = function(a) return udim(-a.Scale, -a.Offset) end
UD2.__add = function(a, b) return udim2(a.X.Scale + b.X.Scale, a.X.Offset + b.X.Offset, a.Y.Scale + b.Y.Scale, a.Y.Offset + b.Y.Offset) end
UD2.__sub = function(a, b) return udim2(a.X.Scale - b.X.Scale, a.X.Offset - b.X.Offset, a.Y.Scale - b.Y.Scale, a.Y.Offset - b.Y.Offset) end
UD2.__unm = function(a) return udim2(-a.X.Scale, -a.X.Offset, -a.Y.Scale, -a.Y.Offset) end
do
	local base = UD2.__index
	UD2.__index = function(u, k)
		if k == "Lerp" or k == "lerp" then
			return function(a, b, t) return udim2(a.X.Scale + (b.X.Scale - a.X.Scale) * t, a.X.Offset + (b.X.Offset - a.X.Offset) * t,
				a.Y.Scale + (b.Y.Scale - a.Y.Scale) * t, a.Y.Offset + (b.Y.Offset - a.Y.Offset) * t) end
		end
		return base(u, k)
	end
end

-- NumberRange, NumberSequence, ColorSequence
local NumberRange, NR = {}, {}
function NumberRange.new(min, max)
	max = max or min
	if max < min then error("NumberRange: invalid range", 2) end
	return setmetatable({ Min = min, Max = max }, NR)
end
NR.__tostring = function(r) return string.format("%g %g ", r.Min, r.Max) end
NR.__eq = function(a, b) return a.Min == b.Min and a.Max == b.Max end

local NumberSequenceKeypoint, NSK, NumberSequence, NS = {}, {}, {}, {}
function NumberSequenceKeypoint.new(time, value, envelope) return setmetatable({ Time = time, Value = value, Envelope = envelope or 0 }, NSK) end
NSK.__eq = function(a, b) return a.Time == b.Time and a.Value == b.Value and a.Envelope == b.Envelope end
NSK.__tostring = function(k) return string.format("%g %g %g", k.Time, k.Value, k.Envelope) end
function NumberSequence.new(a, b)
	local points
	if type(a) == "number" then
		points = { NumberSequenceKeypoint.new(0, a), NumberSequenceKeypoint.new(1, b or a) }
	else
		points = {}
		for i, k in ipairs(a) do points[i] = k end
		if #points < 2 then error("NumberSequence: requires at least 2 keypoints", 2) end
		table.sort(points, function(x, y) return x.Time < y.Time end)
	end
	return setmetatable({ Keypoints = points }, NS)
end
NS.__tostring = function(s) local parts = {} for i, k in ipairs(s.Keypoints) do parts[i] = tostring(k) end return table.concat(parts, " ") .. " " end
NS.__eq = function(a, b)
	if #a.Keypoints ~= #b.Keypoints then return false end
	for i, k in ipairs(a.Keypoints) do if k ~= b.Keypoints[i] then return false end end
	return true
end

local ColorSequenceKeypoint, CSK, ColorSequence, CS = {}, {}, {}, {}
function ColorSequenceKeypoint.new(time, color) return setmetatable({ Time = time, Value = color }, CSK) end
CSK.__eq = function(a, b) return a.Time == b.Time and a.Value == b.Value end
function ColorSequence.new(a, b)
	local points
	if typeof(a) == "Color3" then
		points = { ColorSequenceKeypoint.new(0, a), ColorSequenceKeypoint.new(1, b or a) }
	else
		points = {}
		for i, k in ipairs(a) do points[i] = k end
		if #points < 2 then error("ColorSequence: requires at least 2 keypoints", 2) end
		table.sort(points, function(x, y) return x.Time < y.Time end)
	end
	return setmetatable({ Keypoints = points }, CS)
end
CS.__eq = function(a, b)
	if #a.Keypoints ~= #b.Keypoints then return false end
	for i, k in ipairs(a.Keypoints) do if k ~= b.Keypoints[i] then return false end end
	return true
end

-- Rect, Ray, Region3
local Rect, RC = {}, {}
function Rect.new(a, b, c, d)
	if a == nil then return setmetatable({ Min = v2(), Max = v2() }, RC) end
	if type(a) == "table" then return setmetatable({ Min = a, Max = b }, RC) end
	return setmetatable({ Min = v2(a, b), Max = v2(c, d) }, RC)
end
RC.__index = function(r, k)
	if k == "Width" then return rawget(r, "Max").X - rawget(r, "Min").X end
	if k == "Height" then return rawget(r, "Max").Y - rawget(r, "Min").Y end
	return nil
end
RC.__eq = function(a, b) return a.Min == b.Min and a.Max == b.Max end
RC.__tostring = function(r) return string.format("%g, %g, %g, %g", r.Min.X, r.Min.Y, r.Max.X, r.Max.Y) end

local Ray, RY = {}, {}
function Ray.new(origin, direction) return setmetatable({ Origin = origin or v3(), Direction = direction or v3() }, RY) end
RY.__index = function(r, k)
	if k == "Unit" then return Ray.new(rawget(r, "Origin"), rawget(r, "Direction").Unit) end
	if k == "ClosestPoint" then
		return function(self, p)
			local d = self.Direction.Unit
			local t = math.max(0, (p - self.Origin):Dot(d))
			return self.Origin + d * t
		end
	end
	if k == "Distance" then return function(self, p) return (p - self:ClosestPoint(p)).Magnitude end end
	return nil
end
RY.__tostring = function(r) return "{" .. tostring(r.Origin) .. "}, {" .. tostring(r.Direction) .. "}" end

local Region3, R3 = {}, {}
function Region3.new(min, max)
	min, max = min or v3(), max or v3()
	return setmetatable({ CFrame = CFrame.new((min + max) / 2), Size = max - min, __min = min, __max = max }, R3)
end
R3.__index = function(r, k)
	if k == "ExpandToGrid" then
		return function(self, res)
			local function down(x) return math.floor(x / res) * res end
			local function up(x) return math.ceil(x / res) * res end
			local a, b = rawget(self, "__min"), rawget(self, "__max")
			return Region3.new(v3(down(a.X), down(a.Y), down(a.Z)), v3(up(b.X), up(b.Y), up(b.Z)))
		end
	end
	return nil
end
local Region3int16, R3I = {}, {}
function Region3int16.new(min, max)
	return setmetatable({ Min = min or Vector3int16.new(0, 0, 0), Max = max or Vector3int16.new(0, 0, 0) }, R3I)
end
R3I.__tostring = function(r) return tostring(r.Min) .. "; " .. tostring(r.Max) end
R3I.__eq = function(a, b) return a.Min == b.Min and a.Max == b.Max end

-- Random: a seeded generator (xorshift), as Random.new(seed).
local Random, RN = {}, {}
local function nextBits(r)
	local x = rawget(r, "s")
	x = bit32.bxor(x, bit32.lshift(x, 13))
	x = bit32.bxor(x, bit32.rshift(x, 17))
	x = bit32.bxor(x, bit32.lshift(x, 5))
	rawset(r, "s", x)
	return x
end
local function unit(r) return (nextBits(r) % 16777216) / 16777216 end
function Random.new(seed)
	seed = seed and math.floor(math.abs(seed)) or math.floor(os.clock() * 1e6 + os.time())
	local s = bit32.band(seed, 0xFFFFFFFF)
	if s == 0 then s = 0x9E3779B9 end
	local r = setmetatable({ s = s }, RN)
	for _ = 1, 4 do nextBits(r) end
	return r
end
RN.__index = {
	NextNumber = function(r, min, max)
		min, max = min or 0, max or 1
		return min + (max - min) * unit(r)
	end,
	NextInteger = function(r, min, max)
		if max < min then error("invalid argument #2 to 'NextInteger' (max must be greater than or equal to min)", 2) end
		return min + math.floor(unit(r) * (max - min + 1))
	end,
	NextUnitVector = function(r)
		local z = unit(r) * 2 - 1
		local a = unit(r) * 2 * math.pi
		local s = math.sqrt(1 - z * z)
		return v3(s * math.cos(a), s * math.sin(a), z)
	end,
	Shuffle = function(r, t)
		for i = #t, 2, -1 do
			local j = 1 + math.floor(unit(r) * i)
			t[i], t[j] = t[j], t[i]
		end
	end,
	Clone = function(r) return setmetatable({ s = rawget(r, "s") }, RN) end,
}

-- Font
local Font, FN = {}, {}
local FONT_FAMILIES = { SourceSans = "SourceSansPro", SourceSansBold = "SourceSansPro", SourceSansLight = "SourceSansPro", SourceSansItalic = "SourceSansPro",
	SourceSansSemibold = "SourceSansPro", Gotham = "GothamSSm", GothamBold = "GothamSSm", GothamMedium = "GothamSSm", GothamBlack = "GothamSSm",
	GothamSemibold = "GothamSSm", Arial = "Arial", ArialBold = "Arial", Legacy = "LegacyArial", BuilderSans = "BuilderSans" }
local function fontEnum(enumName, given, default)
	if given == nil then return Enum[enumName][default] end
	return if type(given) == "string" then Enum[enumName][given] else given
end
function Font.new(family, weight, style)
	return setmetatable({ Family = family or "rbxasset://fonts/families/SourceSansPro.json", Weight = fontEnum("FontWeight", weight, "Regular"),
		Style = fontEnum("FontStyle", style, "Normal") }, FN)
end
function Font.fromName(name, weight, style) return Font.new("rbxasset://fonts/families/" .. name .. ".json", weight, style) end
function Font.fromId(id, weight, style) return Font.new("rbxassetid://" .. tostring(id), weight, style) end
function Font.fromEnum(font)
	local name = type(font) == "table" and font.Name or tostring(font)
	local weight = name:find("Bold") and "Bold" or name:find("Semibold") and "SemiBold" or name:find("Medium") and "Medium" or name:find("Light") and "Light" or "Regular"
	return Font.new("rbxasset://fonts/families/" .. (FONT_FAMILIES[name] or name) .. ".json", weight, name:find("Italic") and "Italic" or "Normal")
end
FN.__index = function(f, k)
	if k == "Bold" then return rawget(f, "Weight").Value >= 600 end
	return nil
end
FN.__eq = function(a, b) return a.Family == b.Family and a.Weight == b.Weight and a.Style == b.Style end
FN.__tostring = function(f) return "Font { Family = " .. f.Family .. ", Weight = " .. f.Weight.Name .. ", Style = " .. f.Style.Name .. " }" end

-- DateTime (UTC; the server's local time is UTC)
local DateTime, DT = {}, {}
local function dt(ms) return setmetatable({ UnixTimestampMillis = math.floor(ms), UnixTimestamp = math.floor(ms / 1000) }, DT) end
local function daysFromCivil(y, m, d)
	y = m <= 2 and y - 1 or y
	local era = (y >= 0 and y or y - 399) // 400
	local yoe = y - era * 400
	local doy = (153 * (m + (m > 2 and -3 or 9)) + 2) // 5 + d - 1
	local doe = yoe * 365 + yoe // 4 - yoe // 100 + doy
	return era * 146097 + doe - 719468
end
function DateTime.now() return dt(os.time() * 1000 + math.floor((os.clock() % 1) * 1000)) end
function DateTime.fromUnixTimestamp(s) return dt(s * 1000) end
function DateTime.fromUnixTimestampMillis(ms) return dt(ms) end
function DateTime.fromUniversalTime(y, mo, d, h, mi, s, ms)
	return dt((((daysFromCivil(y or 1970, mo or 1, d or 1) * 24 + (h or 0)) * 60 + (mi or 0)) * 60 + (s or 0)) * 1000 + (ms or 0))
end
DateTime.fromLocalTime = DateTime.fromUniversalTime
function DateTime.fromIsoDate(text)
	local y, mo, d, h, mi, s = tostring(text):match("^(%d+)-(%d+)-(%d+)T(%d+):(%d+):(%d+)")
	if not y then return nil end
	return DateTime.fromUniversalTime(tonumber(y), tonumber(mo), tonumber(d), tonumber(h), tonumber(mi), tonumber(s))
end
local function parts(t)
	local s = math.floor(t.UnixTimestampMillis / 1000)
	local u = os.date("!*t", s)
	return { Year = u.year, Month = u.month, Day = u.day, Hour = u.hour, Minute = u.min, Second = u.sec, Millisecond = t.UnixTimestampMillis % 1000 }
end
DT.__index = {
	ToUniversalTime = parts, ToLocalTime = parts,
	ToIsoDate = function(t) return os.date("!%Y-%m-%dT%H:%M:%SZ", math.floor(t.UnixTimestampMillis / 1000)) end,
	FormatUniversalTime = function(t, format)
		local p = parts(t)
		local out = tostring(format):gsub("YYYY", string.format("%04d", p.Year)):gsub("MM", string.format("%02d", p.Month)):gsub("DD", string.format("%02d", p.Day))
			:gsub("HH", string.format("%02d", p.Hour)):gsub("mm", string.format("%02d", p.Minute)):gsub("ss", string.format("%02d", p.Second))
		return out
	end,
}
DT.__index.FormatLocalTime = DT.__index.FormatUniversalTime
DT.__eq = function(a, b) return a.UnixTimestampMillis == b.UnixTimestampMillis end
DT.__lt = function(a, b) return a.UnixTimestampMillis < b.UnixTimestampMillis end
DT.__le = function(a, b) return a.UnixTimestampMillis <= b.UnixTimestampMillis end

-- PhysicalProperties, Faces, Axes
local PhysicalProperties, PP = {}, {}
local MATERIAL_PHYSICS = { Plastic = { 0.7, 0.3, 0.5 }, SmoothPlastic = { 0.7, 0.2, 0.5 }, Wood = { 0.35, 0.48, 0.2 }, Metal = { 7.85, 0.4, 0.25 },
	Concrete = { 2.4, 0.7, 0.2 }, Glass = { 2.4, 0.25, 0.2 }, Ice = { 0.919, 0.02, 0.15 }, Neon = { 0.7, 0.3, 0.2 }, Grass = { 0.9, 0.4, 0.1 } }
function PhysicalProperties.new(a, friction, elasticity, frictionWeight, elasticityWeight)
	if typeof(a) == "EnumItem" then
		local p = MATERIAL_PHYSICS[a.Name] or MATERIAL_PHYSICS.Plastic
		return setmetatable({ Density = p[1], Friction = p[2], Elasticity = p[3], FrictionWeight = 1, ElasticityWeight = 1 }, PP)
	end
	return setmetatable({ Density = a, Friction = friction, Elasticity = elasticity, FrictionWeight = frictionWeight or 1, ElasticityWeight = elasticityWeight or 1 }, PP)
end
PP.__tostring = function(p) return string.format("%g, %g, %g, %g, %g", p.Density, p.Friction, p.Elasticity, p.FrictionWeight, p.ElasticityWeight) end

local Faces, FC, Axes, AX = {}, {}, {}, {}
function Faces.new(...)
	local f = { Top = false, Bottom = false, Left = false, Right = false, Back = false, Front = false }
	for _, id in ipairs({ ... }) do f[typeof(id) == "EnumItem" and id.Name or tostring(id)] = true end
	return setmetatable(f, FC)
end
function Axes.new(...)
	local a = { X = false, Y = false, Z = false }
	for _, id in ipairs({ ... }) do
		local name = typeof(id) == "EnumItem" and id.Name or tostring(id)
		local axis = ({ Right = "X", Left = "X", Top = "Y", Bottom = "Y", Back = "Z", Front = "Z" })[name] or name
		a[axis] = true
	end
	a.Right, a.Left, a.Top, a.Bottom, a.Back, a.Front = a.X, a.X, a.Y, a.Y, a.Z, a.Z
	return setmetatable(a, AX)
end

-- utf8.graphemes (Roblox's extension): one grapheme per code point here.
if not utf8.graphemes then
	utf8.graphemes = function(s, i, j)
		i = i or 1
		local positions = {}
		for p in utf8.codes(s) do if p >= i and (not j or p <= j) then table.insert(positions, p) end end
		local n = 0
		return function()
			n += 1
			if not positions[n] then return nil end
			local stop = positions[n + 1] and positions[n + 1] - 1 or #s
			return positions[n], stop
		end
	end
end

-- BrickColor: names and colours are in the page.
local BrickColor, BC = {}, { __type = "BrickColor" }
local palette = {}
local function brick(n)
	local info = palette[n]
	if not info then info = host(OP.brick, n); palette[n] = info end
	return setmetatable({ Number = info.n }, BC)
end
BC.__index = function(b, k)
	local n = rawget(b, "Number")
	local info = palette[n]
	if not info then info = host(OP.brick, n); palette[n] = info end
	if k == "Name" or k == "name" then return info.name end
	if k == "Color" then return info.color end
	if k == "number" then return n end
	if k == "r" or k == "g" or k == "b" then return info.color[k] end
	return nil
end
BC.__eq = function(a, b) return a.Number == b.Number end
BC.__tostring = function(b) return b.Name end
function BrickColor.new(a, g, b)
	if type(a) == "number" and g ~= nil then a = Color3.new(a, g, b) end
	return setmetatable({ Number = host(OP.brick, a).n }, BC)
end
function BrickColor.random() return brick(host(OP.brick, "random").n) end
BrickColor.Random = BrickColor.random
function BrickColor.palette(i) return brick(host(OP.brick, "palette", i).n) end
for name, n in pairs({ White = 1, Gray = 194, DarkGray = 199, Black = 26, Red = 21, Yellow = 24, Green = 28, Blue = 23 }) do
	BrickColor[name] = function() return brick(n) end
end

local function plainType(name, fields)
	local mt = { __type = name }
	wire(0, mt)
	return function(values)
		for k, v in pairs(fields) do if values[k] == nil then values[k] = v end end
		return setmetatable(values, mt)
	end
end
local RaycastParams, OverlapParams, TweenInfo = {}, {}, {}
local function listed(self, what) for _, i in ipairs(type(what) == "table" and what or { what }) do table.insert(self.FilterDescendantsInstances, i) end end
local rayParams = plainType("RaycastParams", { IgnoreWater = false, CollisionGroup = "Default", RespectCanCollide = false, BruteForceAllSlow = false, AddToFilter = listed })
local overlapParams = plainType("OverlapParams", { MaxParts = 0, CollisionGroup = "Default", RespectCanCollide = false, BruteForceAllSlow = false, Tolerance = 0, AddToFilter = listed })
function RaycastParams.new() return rayParams({ FilterType = Enum.RaycastFilterType.Exclude, FilterDescendantsInstances = {} }) end
function OverlapParams.new() return overlapParams({ FilterType = Enum.RaycastFilterType.Exclude, FilterDescendantsInstances = {} }) end
local tweenInfo = plainType("TweenInfo", {})
function TweenInfo.new(time, style, direction, repeatCount, reverses, delayTime)
	return tweenInfo({ Time = time or 1, EasingStyle = style or Enum.EasingStyle.Quad, EasingDirection = direction or Enum.EasingDirection.Out, RepeatCount = repeatCount or 0, Reverses = reverses or false, DelayTime = delayTime or 0 })
end
local PathWaypoint = {}
local waypoint = plainType("PathWaypoint", { Label = "" })
function PathWaypoint.new(position, action, label) return waypoint({ Position = position, Action = action or Enum.PathWaypointAction.Walk, Label = label or "" }) end
local rayResult = plainType("RaycastResult", {})

for kind, mt in pairs({ [8] = C3, [9] = UD2, [10] = UD, [11] = V2, [12] = EI, [15] = NR, [16] = BC, [17] = NS, [18] = CS, [19] = RC, [21] = FN }) do wire(kind, mt) end
for name, mt in pairs({ Enum = ET, Enums = EM, Vector2int16 = V2I, Vector3int16 = V3I, NumberSequenceKeypoint = NSK, ColorSequenceKeypoint = CSK, Ray = RY, Region3 = R3, Region3int16 = R3I,
	Random = RN, DateTime = DT, PhysicalProperties = PP, Faces = FC, Axes = AX }) do mt.__type = name; wire(0, mt) end
UD.__type, UD2.__type, V2.__type, NR.__type, NS.__type, CS.__type, RC.__type, FN.__type = "UDim", "UDim2", "Vector2", "NumberRange", "NumberSequence", "ColorSequence", "Rect", "Font"

---------------------------------------------------------------------------
-- Scheduler
local waiting = {} -- { thread, at, since, args }
local clock0 = os.clock()
local now = 0 -- seconds since the start, as of this frame
local function text(...)
	local parts = table.pack(...)
	for i = 1, parts.n do parts[i] = tostring(parts[i]) end
	return table.concat(parts, " ", 1, parts.n)
end
-- Every thread and connection belongs to the script that started it. A script
-- that is destroyed or switched off has its threads dropped and its
-- connections closed.
local owners = setmetatable({}, { __mode = "k" })
local runs = {} -- script id -> its run
local running = nil -- the run whose code runs now
local function newThread(fn, owner)
	local thread = coroutine.create(fn)
	owners[thread] = owner or owners[coroutine.running()] or running
	return thread
end
local function resume(thread, ...)
	local owner = owners[thread]
	if owner and owner.stopped then return end
	local before = running
	running = owner
	local ok, err = coroutine.resume(thread, ...)
	running = before
	if not ok then
		local trace = debug.traceback(thread)
		host(OP.report, "error", (owner and owner.name or "?") .. ": " .. tostring(err), trace)
	end
end
local function wake(thread, ...) if coroutine.status(thread) == "suspended" then resume(thread, ...) end end
local function sleep(t, thread, ...)
	table.insert(waiting, { thread = thread, at = now + t, since = now, args = select("#", ...) > 0 and table.pack(...) or nil })
	return thread
end
local function wait(t)
	sleep(math.max(tonumber(t) or 0, 0), coroutine.running())
	return coroutine.yield()
end
local function threadOf(fn, what)
	if type(fn) == "thread" then return fn end
	if type(fn) ~= "function" then error("invalid argument #" .. what .. " (function or thread expected)", 3) end
	return newThread(fn)
end
local soon = {} -- task.defer, spawn: later in this frame
local function defer(fn, ...)
	local thread = threadOf(fn, 1)
	table.insert(soon, { thread = thread, args = table.pack(...) })
	return thread
end
local function flush()
	for _ = 1, 80 do -- (one that always defers itself again goes on in the next frame)
		if #soon == 0 then return end
		local list = soon
		soon = {}
		for _, w in ipairs(list) do if not w.off then wake(w.thread, table.unpack(w.args, 1, w.args.n)) end end
	end
end
local cancelled = setmetatable({}, { __mode = "k" })
for name, f in pairs({ profilebegin = function() end, profileend = function() end, setmemorycategory = function() return "" end, resetmemorycategory = function() end, getmemorycategory = function() return "" end, dumpcodesize = function() end }) do (debug :: any)[name] = f end
local task = {
	wait = wait, defer = defer,
	spawn = function(fn, ...) local thread = threadOf(fn, 1); if coroutine.status(thread) == "dead" then error("cannot resume dead coroutine", 2) end resume(thread, ...); return thread end,
	delay = function(t, fn, ...) return sleep(math.max(tonumber(t) or 0, 0), threadOf(fn, 2), ...) end,
	cancel = function(thread)
		if type(thread) ~= "thread" then error("invalid argument #1 to 'cancel' (thread expected, got " .. typeof(thread) .. ")", 2) end
		cancelled[thread] = true
		for _, w in ipairs(waiting) do if w.thread == thread then w.off = true end end
		for _, w in ipairs(soon) do if w.thread == thread then w.off = true end end
		pcall(coroutine.close, thread)
	end,
	synchronize = function() end, desynchronize = function() end,
}
local childWaits = {} -- { thread, parent, name, at, warnAt }
local function step(clock)
	now = clock
	flush()
	if #waiting > 0 then
		local due, keep = {}, {}
		for _, w in ipairs(waiting) do if not w.off then table.insert(w.at <= now and due or keep, w) end end
		waiting = keep
		for _, w in ipairs(due) do
			if w.off then continue end
			if w.args then wake(w.thread, table.unpack(w.args, 1, w.args.n)) else wake(w.thread, now - w.since, now) end
		end
	end
	if #childWaits > 0 then
		local list = childWaits
		childWaits = {}
		local keep = {}
		for _, w in ipairs(list) do
			if coroutine.status(w.thread) ~= "suspended" then continue end
			local found = methods.FindFirstChild(w.parent, w.name)
			if found or (w.at and now >= w.at) then wake(w.thread, found)
			else
				if w.warnAt and now >= w.warnAt then w.warnAt = nil; host(OP.report, "warn", "Infinite yield possible on '" .. methods.GetFullName(w.parent) .. ":WaitForChild(\"" .. w.name .. "\")'") end
				table.insert(keep, w)
			end
		end
		for _, w in ipairs(childWaits) do table.insert(keep, w) end
		childWaits = keep
	end
	flush()
end

---------------------------------------------------------------------------
-- Signals: { __i = instance, __e = event }. The page only calls for the ones
-- something here listens to.
local SG, CN = { __type = "RBXScriptSignal" }, { __type = "RBXScriptConnection" }
wire(0, SG); wire(0, CN)
local conns = {} -- instance id -> event -> connections
local function signal(self, event)
	if event == "UnitRay" then local r = host(OP.mouseRay, self); return Ray.new(r[1], r[2]) end -- (the one property whose type the page doesn't have)
	return setmetatable({ __i = self, __e = event }, SG)
end
local connMethods = {}
function connMethods.Disconnect(c)
	if not rawget(c, "Connected") then return end
	rawset(c, "Connected", false)
	local n, event = rawget(c, "__n"), rawget(c, "__e")
	local list = conns[n] and conns[n][event]
	local at = list and table.find(list, c)
	if at then
		table.remove(list, at)
		if #list == 0 then
			conns[n][event] = nil
			if next(conns[n]) == nil then conns[n] = nil end
			host(OP.listen, n, event, false)
		end
	end
	if rawget(c, "__run") then rawget(c, "__run").conns[c] = nil end
end
connMethods.disconnect = connMethods.Disconnect
CN.__index = connMethods
CN.__tostring = function() return "Connection" end
local signalMethods = {}
function signalMethods.Connect(self, fn)
	if type(fn) ~= "function" then error("Attempt to connect failed: Passed value is not a function", 2) end
	local n, event = id(rawget(self, "__i")), rawget(self, "__e")
	local run = owners[coroutine.running()] or running
	local c = setmetatable({ Connected = true, __fn = fn, __n = n, __e = event, __run = run }, CN)
	local mine = conns[n]
	if not mine then mine = {}; conns[n] = mine end
	local list = mine[event]
	if not list then list = {}; mine[event] = list; host(OP.listen, n, event, true) end
	table.insert(list, c)
	if run then run.conns[c] = true end
	return c
end
signalMethods.connect, signalMethods.ConnectParallel = signalMethods.Connect, signalMethods.Connect
function signalMethods.Once(self, fn)
	local c
	c = signalMethods.Connect(self, function(...) connMethods.Disconnect(c); fn(...) end)
	return c
end
signalMethods.once = signalMethods.Once
function signalMethods.Wait(self)
	local thread, c = coroutine.running(), nil
	c = signalMethods.Connect(self, function(...) connMethods.Disconnect(c); wake(thread, ...) end)
	return coroutine.yield()
end
signalMethods.wait = signalMethods.Wait
SG.__index = signalMethods
SG.__eq = function(a, b) return rawget(a, "__i") == rawget(b, "__i") and rawget(a, "__e") == rawget(b, "__e") end
SG.__tostring = function(s) return "Signal " .. rawget(s, "__e") end

local depth = 0
local function emit(n, event, ...)
	local mine = conns[n]
	local list = mine and mine[event]
	if not list then return end
	if depth > 60 then host(OP.report, "error", "Maximum event re-entrancy depth exceeded for " .. event, ""); return end
	depth += 1
	if #list == 1 then
		local c = list[1]
		resume(newThread(rawget(c, "__fn"), rawget(c, "__run")), ...)
	else
		for _, c in ipairs(table.clone(list)) do
			if rawget(c, "Connected") then resume(newThread(rawget(c, "__fn"), rawget(c, "__run")), ...) end
		end
	end
	depth -= 1
end

---------------------------------------------------------------------------
-- Methods. Most are the page's; the ones that wait or call functions are here.
for name, n in pairs(METHODS) do methods[name] = function(self, ...) return host(n, self, ...) end end
local pending = {} -- requests the page answers later: token -> thread
for name, n in pairs(ASYNC) do
	methods[name] = function(self, ...)
		local token = host(n, self, ...)
		pending[token] = coroutine.running()
		local ok, result = coroutine.yield()
		if not ok then error(result, 2) end
		return if type(result) == "table" then table.unpack(result, 1, result.n or #result) else result
	end
end
function methods.WaitForChild(self, name, timeout)
	local found = methods.FindFirstChild(self, name)
	if found then return found end
	table.insert(childWaits, { thread = coroutine.running(), parent = self, name = tostring(name), at = timeout and now + timeout, warnAt = not timeout and now + 5 or nil })
	return coroutine.yield()
end
function methods.GetPropertyChangedSignal(self, name) host(OP.hasProperty, self, name); return signal(self, "~" .. name) end
function methods.GetAttributeChangedSignal(self, name) return signal(self, "@" .. name) end
function methods.GetInstanceAddedSignal(self, tag) return signal(self, "+" .. tag) end
function methods.GetInstanceRemovedSignal(self, tag) return signal(self, "-" .. tag) end
function methods.GetMarkerReachedSignal(self, name) return signal(self, "marker:" .. name) end
function methods.Fire(self, ...) emit(id(self), "Event", ...) end
local callbacks = {} -- instance id -> property -> function
function methods.Invoke(self, ...)
	while true do
		local fn = callbacks[id(self)] and callbacks[id(self)].OnInvoke
		if fn then
			-- What it starts belongs to the script that gave the function, not to the one that calls it.
			local thread = coroutine.running()
			local caller = owners[thread]
			owners[thread] = callbacks[id(self)]["~OnInvoke"] or caller
			local result = table.pack(pcall(fn, ...))
			owners[thread] = caller
			if not result[1] then error(result[2], 0) end
			return table.unpack(result, 2, result.n)
		end
		wait()
	end
end
function methods.InvokeServer(self, ...)
	local token = host(OP.invokeServer, self, ...)
	pending[token] = coroutine.running()
	local ok, result = coroutine.yield()
	if not ok then error(result, 2) end
	return table.unpack(result.v, 1, result.n)
end
function methods.BindToRenderStep(self, name, priority, fn) host(OP.renderStep, name, type(priority) == "number" and priority or priority.Value); callbacks["step:" .. name] = { fn = fn, run = owners[coroutine.running()] } end
function methods.UnbindFromRenderStep(self, name) host(OP.renderStep, name); callbacks["step:" .. name] = nil end
-- Looking around the map: the page gets plain values, the scripts Roblox's types.
local function filter(params)
	if not params then return false, {}, false, "Default", 0 end
	return params.FilterType == Enum.RaycastFilterType.Include, params.FilterDescendantsInstances or {}, params.RespectCanCollide or false, params.CollisionGroup, params.MaxParts or 0
end
function methods.Raycast(self, origin, direction, params)
	if typeof(origin) ~= "Vector3" then error("Argument 1 missing or nil", 2) elseif typeof(direction) ~= "Vector3" then error("Argument 2 missing or nil", 2) end
	local hit = host(OP.raycast, origin, direction, filter(params))
	return hit and rayResult(hit) or nil
end
local function oldRay(ray, list, include, waterToo)
	local hit = host(OP.raycast, ray.Origin, ray.Direction, include, list, false, "Default")
	if not hit then return nil, ray.Origin + ray.Direction, Vector3.zero, Enum.Material.Air end
	return hit.Instance, hit.Position, hit.Normal, hit.Material
end
function methods.FindPartOnRay(self, ray, ignore) return oldRay(ray, ignore and { ignore } or {}, false) end
function methods.FindPartOnRayWithIgnoreList(self, ray, list) return oldRay(ray, list or {}, false) end
function methods.FindPartOnRayWithWhitelist(self, ray, list) return oldRay(ray, list or {}, true) end
function methods.GetPartBoundsInBox(self, frame, size, params) return host(OP.partsInBox, frame, size, filter(params)) end
function methods.GetPartBoundsInRadius(self, at, radius, params) return host(OP.partsInBall, at, radius, filter(params)) end
function methods.GetPartsInPart(self, part, params) return host(OP.partsInPart, part, filter(params)) end
function methods.FindPartsInRegion3(self, region, ignore, max) return host(OP.partsInBox, region.CFrame, region.Size, false, ignore and { ignore } or {}, false, "Default", max or 20) end
function methods.FindPartsInRegion3WithIgnoreList(self, region, list, max) return host(OP.partsInBox, region.CFrame, region.Size, false, list or {}, false, "Default", max or 20) end
function methods.FindPartsInRegion3WithWhiteList(self, region, list, max) return host(OP.partsInBox, region.CFrame, region.Size, true, list or {}, false, "Default", max or 20) end
for _, name in ipairs({ "ViewportPointToRay", "ScreenPointToRay" }) do
	methods[name] = function(self, x, y, depth) local r = host(OP.cameraRay, x, y, depth or 0, name == "ScreenPointToRay"); return Ray.new(r[1], r[2]) end
end
local actions = {}
function methods.BindAction(self, name, fn, button, ...) actions[name] = { fn = fn, run = owners[coroutine.running()] }; host(OP.bindAction, name, 2000, button, { ... }) end
function methods.BindActionAtPriority(self, name, fn, button, priority, ...) actions[name] = { fn = fn, run = owners[coroutine.running()] }; host(OP.bindAction, name, type(priority) == "number" and priority or priority.Value, button, { ... }) end
function methods.UnbindAction(self, name) actions[name] = nil; host(OP.bindAction, name) end
function methods.PreloadAsync(self, list, fn) if fn then for _, i in ipairs(list) do task.spawn(fn, tostring(i), Enum.AssetFetchStatus.Success) end end end
function methods.UpdateAsync() error("DataStores are for the server only", 2) end
function methods.BindToClose() end
for _, name in ipairs({ "TweenSize", "TweenPosition" }) do
	methods[name] = function(self, goal, direction, style, time, override, fn)
		local ok, tween = host(OP.guiTween, self, name == "TweenSize" and "Size" or "Position", goal, direction, style, time or 1, override == true)
		if ok and fn then signalMethods.Once(signal(tween, "Completed"), function(state) fn(state == Enum.PlaybackState.Completed and Enum.TweenStatus.Completed or Enum.TweenStatus.Canceled) end) end
		return ok
	end
end
function methods.TweenSizeAndPosition(self, size, position, direction, style, time, override, fn)
	methods.TweenPosition(self, position, direction, style, time, override)
	return methods.TweenSize(self, size, direction, style, time, override, fn)
end
for old, new in pairs({ findFirstChild = "FindFirstChild", waitForChild = "WaitForChild", children = "GetChildren", getChildren = "GetChildren", isA = "IsA", clone = "Clone", destroy = "Destroy", isDescendantOf = "IsDescendantOf",
	service = "GetService", getService = "GetService", players = "GetPlayers", getPlayers = "GetPlayers", playerFromCharacter = "GetPlayerFromCharacter", play = "Play", stop = "Stop", pause = "Pause",
	loadAnimation = "LoadAnimation", takeDamage = "TakeDamage", findPartOnRay = "FindPartOnRay", addItem = "AddItem", fireServer = "FireServer", equipTool = "EquipTool", unequipTools = "UnequipTools", moveTo = "MoveTo", breakJoints = "BreakJoints", makeJoints = "MakeJoints",
	getMass = "GetMass", getMouse = "GetMouse" }) do methods[old] = methods[new] end

-- Instance properties that hold a function (OnInvoke, OnClientInvoke, ...).
local function callback(self, name, fn)
	local n = id(self)
	callbacks[n] = callbacks[n] or {}
	callbacks[n][name], callbacks[n]["~" .. name] = fn, owners[coroutine.running()] or running
	host(OP.callback, self, name, fn ~= nil)
end
hooks(signal, callback, enumItem, nil)

---------------------------------------------------------------------------
-- require: a ModuleScript runs once; everyone gets what it returned.
local modules = {}
local controls = {
	Enable = function() host(OP.controls, true) end, Disable = function() host(OP.controls, false) end, GetActiveController = function() return nil end,
	GetMoveVector = function() return host(OP.moveVector) end,
}
local playerModule = { controls = controls, cameras = {} }
function playerModule.GetControls() return controls end
function playerModule.GetCameras() return { SetCameraToggle = function() end, ActivateCameraController = function() end } end
function playerModule.GetClickToMoveController() return { Enable = function() end, Disable = function() end } end
local function require(target)
	if typeof(target) ~= "Instance" then error("Attempted to call require with invalid argument(s).", 2) end
	local n = id(target)
	local entry = modules[n]
	if entry then
		if entry.state == "loading" then
			if entry.thread == coroutine.running() then error("Requested module was required recursively", 2) end
			repeat wait() until entry.state ~= "loading"
		end
		if entry.state == "error" then error("Requested module experienced an error while loading", 2) end
		return entry.value
	end
	local kind, name = host(OP.module, target)
	if not kind then error("Attempted to call require with invalid argument(s).", 2) end
	if kind == "player" then modules[n] = { state = "done", value = playerModule }; return playerModule end
	entry = { state = "loading", thread = coroutine.running() }
	modules[n] = entry
	local fn, why = load(target, name)
	local results = fn and table.pack(xpcall(fn, function(e) return tostring(e) .. "\n" .. debug.traceback(nil, 2) end)) or { false, why, n = 2 }
	if not results[1] then
		entry.state = "error"
		host(OP.report, "error", name .. ": " .. tostring(results[2]), "")
		error("Requested module experienced an error while loading", 2)
	end
	if results.n ~= 2 then entry.state = "error"; error("Module code did not return exactly one value", 2) end
	entry.state, entry.value = "done", results[2]
	return entry.value
end

---------------------------------------------------------------------------
-- What the page asks of us
local inside = {}
inside.step = step
inside.flush = flush
function inside.run(self, name)
	local n = id(self)
	if runs[n] then return end
	local fn, why = load(self, name)
	if not fn then host(OP.report, "error", name .. ": " .. tostring(why), ""); return end
	local run = { name = name, conns = {}, stopped = false }
	runs[n] = run
	resume(newThread(fn, run))
end
function inside.stop(n)
	local run = runs[n]
	if not run then return end
	runs[n] = nil
	run.stopped = true
	for c in pairs(table.clone(run.conns)) do connMethods.Disconnect(c) end
end
function inside.forget(n) -- an instance is gone for good
	local mine = conns[n]
	conns[n], callbacks[n] = nil, nil
	if mine then for _, list in pairs(mine) do for _, c in ipairs(list) do rawset(c, "Connected", false); if rawget(c, "__run") then rawget(c, "__run").conns[c] = nil end end end end
end
function inside.done(token, ok, result)
	local thread = pending[token]
	pending[token] = nil
	if thread then wake(thread, ok, result) end
end
function inside.invoke(self, call, ...)
	local args = table.pack(...)
	resume(newThread(function()
		local fn
		while not fn do fn = callbacks[id(self)] and callbacks[id(self)].OnClientInvoke; if not fn then wait() end end
		host(OP.answer, self, call, pcall(fn, table.unpack(args, 1, args.n)))
	end))
end
function inside.rendered(name, dt)
	local s = callbacks["step:" .. name]
	if s then resume(newThread(s.fn, s.run), dt) end
end
function inside.action(name, state, object)
	local a = actions[name]
	if a then resume(newThread(function() host(OP.sunk, name, a.fn(name, state, object) ~= Enum.ContextActionResult.Pass) end, a.run)) end
end
function inside.callback(self, name, token, ...)
	local fn = callbacks[id(self)] and callbacks[id(self)][name]
	local args = table.pack(...)
	resume(newThread(function()
		local ok, result = true, nil
		if fn then ok, result = pcall(fn, table.unpack(args, 1, args.n)) end
		host(OP.called, token, ok, result)
	end))
end
hooks(signal, callback, enumItem, function(self, event, ...)
	if self == nil then return inside[event](...) end
	emit(id(self), event, ...)
end)

---------------------------------------------------------------------------
-- Globals
local G = getfenv(1)
local Instance = {}
function Instance.new(className, parent)
	local i = host(OP.new, className)
	if parent then i.Parent = parent end
	return i
end
function Instance.fromExisting(i) return host(OP.copy, i) end
local game = inst(index.game)
local function clock() return os.clock() - clock0 end
local Content = { fromUri = function(uri) return uri end, fromAssetId = function(n) return "rbxassetid://" .. tostring(n) end, none = "" }
for name, value in pairs({
	game = game, Game = game, workspace = host(OP.workspace), Workspace = host(OP.workspace), shared = {}, _G = {},
	Instance = Instance, Color3 = Color3, BrickColor = BrickColor, UDim = UDim, UDim2 = UDim2, RaycastParams = RaycastParams, OverlapParams = OverlapParams, TweenInfo = TweenInfo, PathWaypoint = PathWaypoint,
	Vector2 = Vector2, Vector2int16 = Vector2int16, Vector3int16 = Vector3int16, NumberRange = NumberRange, NumberSequence = NumberSequence, NumberSequenceKeypoint = NumberSequenceKeypoint, ColorSequence = ColorSequence,
	ColorSequenceKeypoint = ColorSequenceKeypoint, Rect = Rect, Ray = Ray, Region3 = Region3, Region3int16 = Region3int16, Random = Random, Font = Font, DateTime = DateTime, PhysicalProperties = PhysicalProperties, Faces = Faces, Axes = Axes,
	Enum = Enum, Content = Content, require = require, task = task, wait = function(t) return wait(math.max(tonumber(t) or 0, 0.029)) end, delay = function(t, fn, ...) return task.delay(t, fn, ...) end,
	spawn = function(fn, ...) return defer(fn, ...) end,
	tick = function() return host(OP.now) end, time = function() return now end, elapsedTime = clock,
	print = function(...) host(OP.report, "print", text(...)) end, warn = function(...) host(OP.report, "warn", text(...)) end,
	version = function() return "0.748.0.7481526" end, settings = function() return { Rendering = {}, Physics = {}, Network = {}, Studio = {} } end,
	UserSettings = function() return { GetService = function() return methods.GetService(game, "UserGameSettings") end, GameSettings = methods.GetService(game, "UserGameSettings") } end,
	stats = function() return methods.GetService(game, "Stats") end, PluginManager = function() return nil end,
}) do G[name] = value end
for old, new in pairs({ Wait = "wait", Delay = "delay", Spawn = "spawn", ElapsedTime = "elapsedTime" }) do G[old] = G[new] end
for _, name in ipairs({ "__host", "__methods", "__id", "__instance", "__load", "__wire", "__hooks", "__limit" }) do G[name] = nil end
