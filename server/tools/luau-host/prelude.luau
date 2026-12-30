--!nocheck
-- Prelude for luau-host: the Roblox-style environment server Scripts run in.
-- Instances are proxies; every property read/write and method call is a
-- synchronous request to the Node game server, which owns the DataModel.
-- Value types (Vector3, CFrame, Color3, BrickColor) are implemented here.

---------------------------------------------------------------------------
-- JSON

local json = {}
do
	local escapes = { ['"'] = '\\"', ["\\"] = "\\\\", ["\b"] = "\\b", ["\f"] = "\\f", ["\n"] = "\\n", ["\r"] = "\\r", ["\t"] = "\\t" }
	local function encodeString(s)
		return '"' .. s:gsub('[%c"\\]', function(c)
			return escapes[c] or string.format("\\u%04x", c:byte())
		end) .. '"'
	end
	function json.encode(v)
		local t = type(v)
		if v == nil then return "null" end
		if t == "boolean" then return v and "true" or "false" end
		if t == "number" then
			if v ~= v or v == math.huge or v == -math.huge then return "null" end
			return string.format("%.17g", v)
		end
		if t == "string" then return encodeString(v) end
		if t == "table" then
			if rawget(v, 1) ~= nil or next(v) == nil then
				local parts = {}
				for i = 1, #v do parts[i] = json.encode(v[i]) end
				return "[" .. table.concat(parts, ",") .. "]"
			end
			local parts = {}
			for k, value in pairs(v) do
				table.insert(parts, encodeString(tostring(k)) .. ":" .. json.encode(value))
			end
			return "{" .. table.concat(parts, ",") .. "}"
		end
		error("cannot encode " .. t)
	end
	function json.decode(s)
		local pos = 1
		local function ws() pos = s:find("[^ \t\r\n]", pos) or #s + 1 end
		local value
		local function str()
			local out, i = {}, pos + 1
			while true do
				local c = s:sub(i, i)
				if c == '"' then break end
				if c == "\\" then
					local e = s:sub(i + 1, i + 1)
					if e == "u" then
						table.insert(out, utf8.char(tonumber(s:sub(i + 2, i + 5), 16)))
						i += 6
					else
						table.insert(out, ({ b = "\b", f = "\f", n = "\n", r = "\r", t = "\t" })[e] or e)
						i += 2
					end
				else
					local j = s:find('["\\]', i)
					table.insert(out, s:sub(i, j - 1))
					i = j
				end
			end
			pos = i + 1
			return table.concat(out)
		end
		function value()
			ws()
			local c = s:sub(pos, pos)
			if c == "{" then
				local t = {}
				pos += 1
				ws()
				if s:sub(pos, pos) == "}" then pos += 1 return t end
				while true do
					ws()
					local k = str()
					ws(); pos += 1 -- :
					t[k] = value()
					ws()
					local d = s:sub(pos, pos); pos += 1
					if d == "}" then return t end
				end
			elseif c == "[" then
				local t, n = {}, 0
				pos += 1
				ws()
				if s:sub(pos, pos) == "]" then pos += 1 return t end
				while true do
					n += 1
					t[n] = value()
					ws()
					local d = s:sub(pos, pos); pos += 1
					if d == "]" then return t end
				end
			elseif c == '"' then
				return str()
			elseif s:sub(pos, pos + 3) == "true" then pos += 4 return true
			elseif s:sub(pos, pos + 4) == "false" then pos += 5 return false
			elseif s:sub(pos, pos + 3) == "null" then pos += 4 return nil
			else
				local j = s:find("[,%]} \t\r\n]", pos) or #s + 1
				local n = tonumber(s:sub(pos, j - 1))
				pos = j
				return n
			end
		end
		return value()
	end
end
-- The same two in the game server (native/scripts/src/vm.rs) when it has them: each request a script makes goes through
-- both, and here in Luau they were most of its cost. (JSON_CHECK: both kept, to compare them.)
local luauJson = { encode = json.encode, decode = json.decode }
if __host_json_encode and __host_json_decode then
	json.encode = __host_json_encode
	json.decode = __host_json_decode
end

---------------------------------------------------------------------------
-- Value types

local Vector3, CFrame, Color3, BrickColor = {}, {}, {}, {}
local V3, CF, C3, BC = {}, {}, {}, {}

local function v3(x, y, z) return setmetatable({ X = x or 0, Y = y or 0, Z = z or 0 }, V3) end
Vector3.new = v3
V3.__index = function(v, k)
	if k == "x" then return rawget(v, "X") end
	if k == "y" then return rawget(v, "Y") end
	if k == "z" then return rawget(v, "Z") end
	if k == "Magnitude" or k == "magnitude" then return math.sqrt(v.X * v.X + v.Y * v.Y + v.Z * v.Z) end
	if k == "Unit" or k == "unit" then
		local m = math.sqrt(v.X * v.X + v.Y * v.Y + v.Z * v.Z)
		return m > 0 and v3(v.X / m, v.Y / m, v.Z / m) or v3()
	end
	if k == "Dot" then return function(a, b) return a.X * b.X + a.Y * b.Y + a.Z * b.Z end end
	if k == "Cross" then return function(a, b) return v3(a.Y * b.Z - a.Z * b.Y, a.Z * b.X - a.X * b.Z, a.X * b.Y - a.Y * b.X) end end
	if k == "Lerp" or k == "lerp" then return function(a, b, t) return a + (b - a) * t end end
	return nil
end
local function num(x) return type(x) == "number" end
V3.__add = function(a, b) return v3(a.X + b.X, a.Y + b.Y, a.Z + b.Z) end
V3.__sub = function(a, b) return v3(a.X - b.X, a.Y - b.Y, a.Z - b.Z) end
V3.__mul = function(a, b)
	if num(a) then return v3(a * b.X, a * b.Y, a * b.Z) end
	if num(b) then return v3(a.X * b, a.Y * b, a.Z * b) end
	return v3(a.X * b.X, a.Y * b.Y, a.Z * b.Z)
end
V3.__div = function(a, b)
	if num(b) then return v3(a.X / b, a.Y / b, a.Z / b) end
	return v3(a.X / b.X, a.Y / b.Y, a.Z / b.Z)
end
V3.__unm = function(a) return v3(-a.X, -a.Y, -a.Z) end
V3.__eq = function(a, b) return a.X == b.X and a.Y == b.Y and a.Z == b.Z end
V3.__tostring = function(v) return string.format("%g, %g, %g", v.X, v.Y, v.Z) end
V3.__type = "Vector3"

-- CFrame: position + row-major rotation matrix (same layout as the place file).
local function cf(m) return setmetatable({ m = m }, CF) end
local function rot(x, y, z, r) return cf({ x, y, z, r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9] }) end
function CFrame.new(a, b, c, ...)
	local rest = { ... }
	if a == nil then return rot(0, 0, 0, { 1, 0, 0, 0, 1, 0, 0, 0, 1 }) end
	if type(a) == "table" and b == nil then return rot(a.X, a.Y, a.Z, { 1, 0, 0, 0, 1, 0, 0, 0, 1 }) end
	if type(a) == "table" and type(b) == "table" then
		-- CFrame.new(position, lookAt)
		local f = (b - a).Unit
		local r = Vector3.new(0, 1, 0):Cross(-f)
		if r.Magnitude < 1e-6 then r = Vector3.new(1, 0, 0) end
		r = r.Unit
		local u = (-f):Cross(r)
		return rot(a.X, a.Y, a.Z, { r.X, u.X, -f.X, r.Y, u.Y, -f.Y, r.Z, u.Z, -f.Z })
	end
	if #rest == 9 then return rot(a, b, c, rest) end
	if #rest == 4 then
		-- quaternion qx, qy, qz, qw
		local qx, qy, qz, qw = rest[1], rest[2], rest[3], rest[4]
		return rot(a, b, c, {
			1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qz * qw), 2 * (qx * qz + qy * qw),
			2 * (qx * qy + qz * qw), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qx * qw),
			2 * (qx * qz - qy * qw), 2 * (qy * qz + qx * qw), 1 - 2 * (qx * qx + qy * qy),
		})
	end
	return rot(a, b, c, { 1, 0, 0, 0, 1, 0, 0, 0, 1 })
end
local function matmul(a, b)
	local m = {}
	for i = 0, 2 do
		for j = 0, 2 do
			m[i * 3 + j + 1] = a[4 + i * 3] * b[4 + j] + a[5 + i * 3] * b[7 + j] + a[6 + i * 3] * b[10 + j]
		end
	end
	return m
end
function CFrame.Angles(rx, ry, rz)
	local cx, sx, cy, sy, cz, sz = math.cos(rx), math.sin(rx), math.cos(ry), math.sin(ry), math.cos(rz), math.sin(rz)
	local X = { 0, 0, 0, 1, 0, 0, 0, cx, -sx, 0, sx, cx }
	local Y = { 0, 0, 0, cy, 0, sy, 0, 1, 0, -sy, 0, cy }
	local Z = { 0, 0, 0, cz, -sz, 0, sz, cz, 0, 0, 0, 1 }
	local xy = matmul(X, Y)
	local r = matmul({ 0, 0, 0, table.unpack(xy) }, Z)
	return rot(0, 0, 0, r)
end
CFrame.fromEulerAnglesXYZ = CFrame.Angles
local function apply(c, v)
	local m = c.m
	return v3(m[1] + m[4] * v.X + m[5] * v.Y + m[6] * v.Z, m[2] + m[7] * v.X + m[8] * v.Y + m[9] * v.Z, m[3] + m[10] * v.X + m[11] * v.Y + m[12] * v.Z)
end
local function inverse(c)
	local m = c.m
	local r = { m[4], m[7], m[10], m[5], m[8], m[11], m[6], m[9], m[12] }
	local x, y, z = m[1], m[2], m[3]
	return rot(-(r[1] * x + r[2] * y + r[3] * z), -(r[4] * x + r[5] * y + r[6] * z), -(r[7] * x + r[8] * y + r[9] * z), r)
end
CF.__index = function(c, k)
	local m = c.m
	if k == "p" or k == "Position" or k == "position" then return v3(m[1], m[2], m[3]) end
	if k == "X" or k == "x" then return m[1] end
	if k == "Y" or k == "y" then return m[2] end
	if k == "Z" or k == "z" then return m[3] end
	if k == "lookVector" or k == "LookVector" then return v3(-m[6], -m[9], -m[12]) end
	if k == "RightVector" then return v3(m[4], m[7], m[10]) end
	if k == "UpVector" then return v3(m[5], m[8], m[11]) end
	if k == "inverse" or k == "Inverse" then return inverse end
	if k == "toWorldSpace" or k == "ToWorldSpace" then return function(a, b) return a * b end end
	if k == "toObjectSpace" or k == "ToObjectSpace" then return function(a, b) return inverse(a) * b end end
	if k == "pointToWorldSpace" or k == "PointToWorldSpace" then return apply end
	if k == "pointToObjectSpace" or k == "PointToObjectSpace" then return function(a, v) return apply(inverse(a), v) end end
	if k == "components" or k == "GetComponents" then return function(a) return table.unpack(a.m) end end
	return nil
end
CF.__mul = function(a, b)
	if getmetatable(b) == V3 then return apply(a, b) end
	local p = apply(a, v3(b.m[1], b.m[2], b.m[3]))
	return rot(p.X, p.Y, p.Z, matmul(a.m, b.m))
end
CF.__add = function(a, v) local m = table.clone(a.m); m[1] += v.X; m[2] += v.Y; m[3] += v.Z; return cf(m) end
CF.__sub = function(a, v) local m = table.clone(a.m); m[1] -= v.X; m[2] -= v.Y; m[3] -= v.Z; return cf(m) end
CF.__tostring = function(c) return table.concat(c.m, ", ") end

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

Vector3.zero = v3(0, 0, 0)
Vector3.one = v3(1, 1, 1)
Vector3.xAxis, Vector3.yAxis, Vector3.zAxis = v3(1, 0, 0), v3(0, 1, 0), v3(0, 0, 1)
CFrame.identity = CFrame.new()
CFrame.lookAt = function(at, target) return CFrame.new(at, target) end
local cfindex = CF.__index
CF.__index = function(c, k)
	if k == "Rotation" then local m = table.clone(c.m); m[1], m[2], m[3] = 0, 0, 0; return cf(m) end
	if k == "Lerp" or k == "lerp" then
		return function(a, b, t)
			local m = table.clone(t < 0.5 and a.m or b.m)
			for i = 1, 3 do m[i] = a.m[i] + (b.m[i] - a.m[i]) * t end
			return cf(m)
		end
	end
	return cfindex(c, k)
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

-- Enums: every enum and item of Roblox's API (gameserver/fixtures/roblox-api.json),
-- fetched from the game server the first time a script uses Enum.
local EI, ET = {}, {}
local enumTypes = {}
-- Deprecated item names that still work in Roblox (old games use them; OHIO's RayHandler: RaycastFilterType.Blacklist).
local ENUM_ALIASES = {
	RaycastFilterType = { Blacklist = "Exclude", Whitelist = "Include" },
}
local enumData = nil
local function loadEnums()
	if not enumData then enumData = __rpc({ op = "enums" }) or {} end
	return enumData
end
local function enumType(enumName)
	local t = enumTypes[enumName]
	if t then return t end
	t = setmetatable({ __name = enumName, __items = {} }, ET)
	enumTypes[enumName] = t
	return t
end
local function makeItem(t, name, value)
	local items = rawget(t, "__items")
	local e = items[name]
	if not e then
		e = setmetatable({ Name = name, Value = value, EnumType = t, __enum = rawget(t, "__name") }, EI)
		items[name] = e
	end
	return e
end
ET.__index = function(t, k)
	if k == "GetEnumItems" then
		return function(self)
			local out = {}
			for name, value in pairs(loadEnums()[rawget(self, "__name")] or {}) do table.insert(out, makeItem(self, name, value)) end
			table.sort(out, function(a, b) return a.Value < b.Value end)
			return out
		end
	end
	if k == "FromName" then return function(self, name) return self[name] end end
	if k == "FromValue" then
		return function(self, value)
			for name, v in pairs(loadEnums()[rawget(self, "__name")] or {}) do if v == value then return makeItem(self, name, v) end end
			return nil
		end
	end
	local items = loadEnums()[rawget(t, "__name")]
	if items then
		local value = items[k]
		-- A deprecated name the API list leaves out: Roblox still answers it with the current item.
		local alias = ENUM_ALIASES[rawget(t, "__name")]
		if value == nil and alias and alias[k] and items[alias[k]] ~= nil then return makeItem(t, alias[k], items[alias[k]]) end
		if value == nil then error(tostring(k) .. " is not a valid member of \"Enum." .. rawget(t, "__name") .. "\"", 2) end
		return makeItem(t, k, value)
	end
	return makeItem(t, k, 0) -- an enum newer than the API list: keep going
end
ET.__tostring = function(t) return rawget(t, "__name") end
EI.__tostring = function(e) return "Enum." .. rawget(e, "__enum") .. "." .. e.Name end
EI.__index = function(e, k)
	if k == "IsA" then return function(self, name) return rawget(self, "__enum") == name end end
	return nil
end
local Enum = setmetatable({}, {
	__index = function(_, enumName)
		if enumName == "GetEnums" then
			return function()
				local out = {}
				for name in pairs(loadEnums()) do table.insert(out, enumType(name)) end
				return out
			end
		end
		return enumType(enumName)
	end,
	__tostring = function() return "Enums" end,
})
local function enumItem(enumName, value)
	for name, v in pairs(loadEnums()[enumName] or {}) do if v == value then return makeItem(enumType(enumName), name, v) end end
	return makeItem(enumType(enumName), tostring(value), value)
end

---------------------------------------------------------------------------
-- More of Roblox's data types

local TYPEOF = {} -- metatable -> typeof name
TYPEOF[V3], TYPEOF[CF], TYPEOF[C3], TYPEOF[EI], TYPEOF[ET] = "Vector3", "CFrame", "Color3", "EnumItem", "Enum"
TYPEOF[UD], TYPEOF[UD2] = "UDim", "UDim2"
local fuzzy = function(a, b, eps) return math.abs(a - b) <= (eps or 1e-5) end

-- Vector3: the rest of its methods.
do
	local base = V3.__index
	local function each(f) return function(v) return v3(f(v.X), f(v.Y), f(v.Z)) end end
	local extra = {
		Min = function(a, ...) local x, y, z = a.X, a.Y, a.Z; for _, b in ipairs({ ... }) do x, y, z = math.min(x, b.X), math.min(y, b.Y), math.min(z, b.Z) end return v3(x, y, z) end,
		Max = function(a, ...) local x, y, z = a.X, a.Y, a.Z; for _, b in ipairs({ ... }) do x, y, z = math.max(x, b.X), math.max(y, b.Y), math.max(z, b.Z) end return v3(x, y, z) end,
		Abs = each(math.abs), Floor = each(math.floor), Ceil = each(math.ceil), Sign = each(math.sign),
		FuzzyEq = function(a, b, eps) return fuzzy(a.X, b.X, eps) and fuzzy(a.Y, b.Y, eps) and fuzzy(a.Z, b.Z, eps) end,
		Angle = function(a, b, axis)
			local ma, mb = a.Magnitude, b.Magnitude
			if ma == 0 or mb == 0 then return 0 end
			local angle = math.acos(math.clamp((a.X * b.X + a.Y * b.Y + a.Z * b.Z) / (ma * mb), -1, 1))
			if axis then
				local c = a:Cross(b)
				if c.X * axis.X + c.Y * axis.Y + c.Z * axis.Z < 0 then angle = -angle end
			end
			return angle
		end,
	}
	V3.__index = function(v, k) return extra[k] or base(v, k) end
	V3.__idiv = function(a, b)
		if num(b) then return v3(a.X // b, a.Y // b, a.Z // b) end
		return v3(a.X // b.X, a.Y // b.Y, a.Z // b.Z)
	end
	local normals = { [0] = v3(1, 0, 0), v3(0, 1, 0), v3(0, 0, 1), v3(-1, 0, 0), v3(0, -1, 0), v3(0, 0, -1) }
	local byName = { Right = 0, Top = 1, Back = 2, Left = 3, Bottom = 4, Front = 5 }
	function Vector3.FromNormalId(id) return normals[type(id) == "table" and (byName[id.Name] or 0) or id] end
	function Vector3.FromAxis(axis)
		local name = type(axis) == "table" and axis.Name or axis
		return name == "X" and v3(1, 0, 0) or name == "Y" and v3(0, 1, 0) or v3(0, 0, 1)
	end
end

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
TYPEOF[V2] = "Vector2"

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
TYPEOF[V2I], TYPEOF[V3I] = "Vector2int16", "Vector3int16"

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

-- CFrame: the rest of its constructors and methods.
do
	local function quatOf(m)
		local r00, r01, r02, r10, r11, r12, r20, r21, r22 = m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11], m[12]
		local trace = r00 + r11 + r22
		local qw, qx, qy, qz
		if trace > 0 then
			local s = math.sqrt(1 + trace) * 2
			qw, qx, qy, qz = s / 4, (r21 - r12) / s, (r02 - r20) / s, (r10 - r01) / s
		elseif r00 > r11 and r00 > r22 then
			local s = math.sqrt(1 + r00 - r11 - r22) * 2
			qw, qx, qy, qz = (r21 - r12) / s, s / 4, (r01 + r10) / s, (r02 + r20) / s
		elseif r11 > r22 then
			local s = math.sqrt(1 + r11 - r00 - r22) * 2
			qw, qx, qy, qz = (r02 - r20) / s, (r01 + r10) / s, s / 4, (r12 + r21) / s
		else
			local s = math.sqrt(1 + r22 - r00 - r11) * 2
			qw, qx, qy, qz = (r10 - r01) / s, (r02 + r20) / s, (r12 + r21) / s, s / 4
		end
		return qx, qy, qz, qw
	end
	local function fromQuat(x, y, z, qx, qy, qz, qw) return CFrame.new(x, y, z, qx, qy, qz, qw) end
	local function eulerXYZ(c)
		local m = c.m
		local ry = math.asin(math.clamp(m[6], -1, 1))
		local rx, rz
		if math.abs(m[6]) < 0.9999999 then
			rx, rz = math.atan2(-m[9], m[12]), math.atan2(-m[5], m[4])
		else
			rx, rz = math.atan2(m[11], m[8]), 0
		end
		return rx, ry, rz
	end
	local function eulerYXZ(c)
		local m = c.m
		local rx = math.asin(math.clamp(-m[9], -1, 1))
		local ry, rz
		if math.abs(m[9]) < 0.9999999 then
			ry, rz = math.atan2(m[6], m[12]), math.atan2(m[7], m[8])
		else
			ry, rz = math.atan2(-m[10], m[4]), 0
		end
		return rx, ry, rz
	end
	function CFrame.fromEulerAnglesYXZ(rx, ry, rz)
		return CFrame.Angles(0, ry, 0) * CFrame.Angles(rx, 0, 0) * CFrame.Angles(0, 0, rz)
	end
	CFrame.fromOrientation = CFrame.fromEulerAnglesYXZ
	CFrame.fromEulerAngles = function(rx, ry, rz, order) return CFrame.Angles(rx, ry, rz) end
	function CFrame.fromAxisAngle(axis, angle)
		local u = axis.Unit
		local s = math.sin(angle / 2)
		return CFrame.new(0, 0, 0, u.X * s, u.Y * s, u.Z * s, math.cos(angle / 2))
	end
	function CFrame.fromMatrix(pos, vX, vY, vZ)
		vZ = vZ or vX:Cross(vY).Unit
		return rot(pos.X, pos.Y, pos.Z, { vX.X, vY.X, vZ.X, vX.Y, vY.Y, vZ.Y, vX.Z, vY.Z, vZ.Z })
	end
	function CFrame.lookAlong(at, direction, up)
		return CFrame.new(at, at + direction)
	end
	local function rotate(c, v)
		local m = c.m
		return v3(m[4] * v.X + m[5] * v.Y + m[6] * v.Z, m[7] * v.X + m[8] * v.Y + m[9] * v.Z, m[10] * v.X + m[11] * v.Y + m[12] * v.Z)
	end
	local function unrotate(c, v)
		local m = c.m
		return v3(m[4] * v.X + m[7] * v.Y + m[10] * v.Z, m[5] * v.X + m[8] * v.Y + m[11] * v.Z, m[6] * v.X + m[9] * v.Y + m[12] * v.Z)
	end
	local methods = {
		ToEulerAnglesXYZ = eulerXYZ, toEulerAnglesXYZ = eulerXYZ,
		ToEulerAnglesYXZ = eulerYXZ, toEulerAnglesYXZ = eulerYXZ, ToOrientation = eulerYXZ,
		ToAxisAngle = function(c)
			local qx, qy, qz, qw = quatOf(c.m)
			local angle = 2 * math.acos(math.clamp(qw, -1, 1))
			local s = math.sqrt(1 - qw * qw)
			if s < 1e-6 then return v3(1, 0, 0), 0 end
			return v3(qx / s, qy / s, qz / s), angle
		end,
		VectorToWorldSpace = function(c, ...) local out = {} for i, v in ipairs({ ... }) do out[i] = rotate(c, v) end return table.unpack(out) end,
		VectorToObjectSpace = function(c, ...) local out = {} for i, v in ipairs({ ... }) do out[i] = unrotate(c, v) end return table.unpack(out) end,
		Orthonormalize = function(c)
			local m = c.m
			local x = v3(m[4], m[7], m[10]).Unit
			local y = v3(m[5], m[8], m[11])
			local z = x:Cross(y).Unit
			y = z:Cross(x).Unit
			return CFrame.fromMatrix(v3(m[1], m[2], m[3]), x, y, z)
		end,
		FuzzyEq = function(a, b, eps)
			for i = 1, 12 do if not fuzzy(a.m[i], b.m[i], eps) then return false end end
			return true
		end,
		AngleBetween = function(a, b)
			local _, angle = (a:Inverse() * b):ToAxisAngle()
			return angle
		end,
		Lerp = function(a, b, t)
			local ax, ay, az, aw = quatOf(a.m)
			local bx, by, bz, bw = quatOf(b.m)
			local dot = ax * bx + ay * by + az * bz + aw * bw
			if dot < 0 then bx, by, bz, bw, dot = -bx, -by, -bz, -bw, -dot end
			local k0, k1
			if dot > 0.9995 then
				k0, k1 = 1 - t, t
			else
				local theta = math.acos(dot)
				local s = math.sin(theta)
				k0, k1 = math.sin((1 - t) * theta) / s, math.sin(t * theta) / s
			end
			local qx, qy, qz, qw = ax * k0 + bx * k1, ay * k0 + by * k1, az * k0 + bz * k1, aw * k0 + bw * k1
			local n = math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw)
			return fromQuat(a.m[1] + (b.m[1] - a.m[1]) * t, a.m[2] + (b.m[2] - a.m[2]) * t, a.m[3] + (b.m[3] - a.m[3]) * t, qx / n, qy / n, qz / n, qw / n)
		end,
	}
	methods.lerp = methods.Lerp
	methods.vectorToWorldSpace, methods.vectorToObjectSpace = methods.VectorToWorldSpace, methods.VectorToObjectSpace
	local base = CF.__index
	CF.__index = function(c, k)
		local m = c.m
		if k == "XVector" then return v3(m[4], m[7], m[10]) end
		if k == "YVector" then return v3(m[5], m[8], m[11]) end
		if k == "ZVector" then return v3(m[6], m[9], m[12]) end
		if k == "rightVector" then return v3(m[4], m[7], m[10]) end
		if k == "upVector" then return v3(m[5], m[8], m[11]) end
		if k == "R00" then return m[4] elseif k == "R01" then return m[5] elseif k == "R02" then return m[6]
		elseif k == "R10" then return m[7] elseif k == "R11" then return m[8] elseif k == "R12" then return m[9]
		elseif k == "R20" then return m[10] elseif k == "R21" then return m[11] elseif k == "R22" then return m[12] end
		return methods[k] or base(c, k)
	end
	CF.__eq = function(a, b) for i = 1, 12 do if a.m[i] ~= b.m[i] then return false end end return true end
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
TYPEOF[NR] = "NumberRange"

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
TYPEOF[NSK], TYPEOF[NS] = "NumberSequenceKeypoint", "NumberSequence"

local ColorSequenceKeypoint, CSK, ColorSequence, CS = {}, {}, {}, {}
function ColorSequenceKeypoint.new(time, color) return setmetatable({ Time = time, Value = color }, CSK) end
CSK.__eq = function(a, b) return a.Time == b.Time and a.Value == b.Value end
function ColorSequence.new(a, b)
	local points
	if getmetatable(a) == C3 then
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
TYPEOF[CSK], TYPEOF[CS] = "ColorSequenceKeypoint", "ColorSequence"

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
TYPEOF[RC] = "Rect"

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
TYPEOF[RY] = "Ray"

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
TYPEOF[R3] = "Region3"
local Region3int16, R3I = {}, {}
function Region3int16.new(min, max)
	return setmetatable({ Min = min or Vector3int16.new(0, 0, 0), Max = max or Vector3int16.new(0, 0, 0) }, R3I)
end
R3I.__tostring = function(r) return tostring(r.Min) .. "; " .. tostring(r.Max) end
R3I.__eq = function(a, b) return a.Min == b.Min and a.Max == b.Max end
TYPEOF[R3I] = "Region3int16"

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
Random.new = Random.new
TYPEOF[RN] = "Random"

-- Font
local Font, FN = {}, {}
local FONT_FAMILIES = { SourceSans = "SourceSansPro", SourceSansBold = "SourceSansPro", SourceSansLight = "SourceSansPro", SourceSansItalic = "SourceSansPro",
	SourceSansSemibold = "SourceSansPro", Gotham = "GothamSSm", GothamBold = "GothamSSm", GothamMedium = "GothamSSm", GothamBlack = "GothamSSm",
	GothamSemibold = "GothamSSm", Arial = "Arial", ArialBold = "Arial", Legacy = "LegacyArial", BuilderSans = "BuilderSans" }
local function fontEnum(enumName, given, default)
	if type(given) == "table" then return given end
	if given == nil then return Enum[enumName][default] end
	return Enum[enumName][tostring(given)]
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
TYPEOF[FN] = "Font"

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
TYPEOF[DT] = "DateTime"

-- PhysicalProperties, Faces, Axes
local PhysicalProperties, PP = {}, {}
local MATERIAL_PHYSICS = { Plastic = { 0.7, 0.3, 0.5 }, SmoothPlastic = { 0.7, 0.2, 0.5 }, Wood = { 0.35, 0.48, 0.2 }, Metal = { 7.85, 0.4, 0.25 },
	Concrete = { 2.4, 0.7, 0.2 }, Glass = { 2.4, 0.25, 0.2 }, Ice = { 0.919, 0.02, 0.15 }, Neon = { 0.7, 0.3, 0.2 }, Grass = { 0.9, 0.4, 0.1 } }
function PhysicalProperties.new(a, friction, elasticity, frictionWeight, elasticityWeight)
	if type(a) == "table" then
		local p = MATERIAL_PHYSICS[a.Name] or MATERIAL_PHYSICS.Plastic
		return setmetatable({ Density = p[1], Friction = p[2], Elasticity = p[3], FrictionWeight = 1, ElasticityWeight = 1 }, PP)
	end
	return setmetatable({ Density = a, Friction = friction, Elasticity = elasticity, FrictionWeight = frictionWeight or 1, ElasticityWeight = elasticityWeight or 1 }, PP)
end
PP.__tostring = function(p) return string.format("%g, %g, %g, %g, %g", p.Density, p.Friction, p.Elasticity, p.FrictionWeight, p.ElasticityWeight) end
TYPEOF[PP] = "PhysicalProperties"

local Faces, FC, Axes, AX = {}, {}, {}, {}
function Faces.new(...)
	local f = { Top = false, Bottom = false, Left = false, Right = false, Back = false, Front = false }
	for _, id in ipairs({ ... }) do f[type(id) == "table" and id.Name or tostring(id)] = true end
	return setmetatable(f, FC)
end
function Axes.new(...)
	local a = { X = false, Y = false, Z = false }
	for _, id in ipairs({ ... }) do
		local name = type(id) == "table" and id.Name or tostring(id)
		local axis = ({ Right = "X", Left = "X", Top = "Y", Bottom = "Y", Back = "Z", Front = "Z" })[name] or name
		a[axis] = true
	end
	a.Right, a.Left, a.Top, a.Bottom, a.Back, a.Front = a.X, a.X, a.Y, a.Y, a.Z, a.Z
	return setmetatable(a, AX)
end
TYPEOF[FC], TYPEOF[AX] = "Faces", "Axes"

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

local RaycastParams, OverlapParams = {}, {}
function RaycastParams.new()
	return { FilterType = Enum.RaycastFilterType.Exclude, FilterDescendantsInstances = {}, IgnoreWater = false,
		CollisionGroup = "Default", RespectCanCollide = false }
end
function OverlapParams.new()
	return { FilterType = Enum.RaycastFilterType.Exclude, FilterDescendantsInstances = {}, MaxParts = 0,
		CollisionGroup = "Default", RespectCanCollide = false }
end
local TweenInfo = {}
function TweenInfo.new(time, style, direction, repeatCount, reverses, delayTime)
	return { Time = time or 1, EasingStyle = style or Enum.EasingStyle.Quad, EasingDirection = direction or Enum.EasingDirection.Out,
		RepeatCount = repeatCount or 0, Reverses = reverses or false, DelayTime = delayTime or 0 }
end

-- BrickColor: the Node side resolves names, palettes and colours.
local function bc(n) return setmetatable({ Number = n }, BC) end
BC.__index = function(b, k)
	if k == "Name" or k == "Color" or k == "r" or k == "g" or k == "b" then
		local info = __rpc({ op = "brickcolor", n = rawget(b, "Number") })
		if k == "Name" then return info.name end
		local color = c3(info.r, info.g, info.b)
		if k == "Color" then return color end
		return color[k]
	end
	if k == "number" then return rawget(b, "Number") end
	return nil
end
BC.__eq = function(a, b) return a.Number == b.Number end
BC.__tostring = function(b) return b.Name end
function BrickColor.new(a, g, b)
	if type(a) == "number" and g == nil then return bc(a) end
	local query = type(a) == "string" and { op = "brickcolor", name = a }
		or type(a) == "table" and { op = "brickcolor", rgb = { a.r, a.g, a.b } }
		or { op = "brickcolor", rgb = { a, g, b } }
	return bc(__rpc(query).n)
end
function BrickColor.random() return bc(__rpc({ op = "brickcolor", random = true }).n) end
for name, n in pairs({ White = 1, Gray = 194, DarkGray = 199, Black = 26, Red = 21, Yellow = 24, Green = 28, Blue = 23 }) do
	BrickColor[name] = function() return bc(n) end
end

---------------------------------------------------------------------------
-- Instances, signals and RPC

local proxies = setmetatable({}, { __mode = "v" })
local Instance = {}
local IM = {}
local luaServices = {} -- services made here, not on the host (Debris, HttpService, ...; below)
local connections = {}
local nextConnection = 0

local function proxy(id)
	local p = proxies[id]
	if not p then
		p = setmetatable({ __id = id }, IM)
		proxies[id] = p
	end
	return p
end

local function marshal(v)
	-- (plain values and plain tables first: they are most of what a request carries)
	if type(v) ~= "table" then return v end
	local mt = getmetatable(v)
	if mt == nil then
		local out = {}
		for k, x in pairs(v) do out[k] = type(x) == "table" and marshal(x) or x end
		return out
	end
	if mt == IM then return { ["$i"] = v.__id } end
	if mt == V3 then return { ["$v3"] = { v.X, v.Y, v.Z } } end
	if mt == CF then return { ["$cf"] = v.m } end
	if mt == C3 then return { ["$c3"] = { v.r, v.g, v.b } } end
	if mt == BC then return { ["$bc"] = v.Number } end
	if mt == EI then return { ["$enum"] = rawget(v, "__enum") .. "." .. v.Name, v = v.Value } end
	if mt == UD2 then return { ["$ud2"] = { v.X.Scale, v.X.Offset, v.Y.Scale, v.Y.Offset } } end
	if mt == UD then return { ["$ud"] = { v.Scale, v.Offset } } end
	if mt == V2 then return { ["$v2"] = { v.X, v.Y } } end
	if mt == V2I then return { ["$v2i"] = { v.X, v.Y } } end
	if mt == V3I then return { ["$v3i"] = { v.X, v.Y, v.Z } } end
	if mt == NR then return { ["$nr"] = { v.Min, v.Max } } end
	if mt == NS then
		local out = {}
		for i, k in ipairs(v.Keypoints) do out[i] = { k.Time, k.Value, k.Envelope } end
		return { ["$ns"] = out }
	end
	if mt == CS then
		local out = {}
		for i, k in ipairs(v.Keypoints) do out[i] = { k.Time, k.Value.r, k.Value.g, k.Value.b } end
		return { ["$cs"] = out }
	end
	if mt == RC then return { ["$rect"] = { v.Min.X, v.Min.Y, v.Max.X, v.Max.Y } } end
	if mt == RY then return { ["$ray"] = { { v.Origin.X, v.Origin.Y, v.Origin.Z }, { v.Direction.X, v.Direction.Y, v.Direction.Z } } } end
	if mt == FN then return { ["$font"] = { v.Family, v.Weight.Value, v.Style.Name } } end
	if mt == PP then return { ["$pp"] = { v.Density, v.Friction, v.Elasticity, v.FrictionWeight, v.ElasticityWeight } } end
	if mt == FC then return { ["$faces"] = { Right = v.Right, Top = v.Top, Back = v.Back, Left = v.Left, Bottom = v.Bottom, Front = v.Front } } end
	if mt == AX then return { ["$axes"] = { X = v.X, Y = v.Y, Z = v.Z } } end
	if mt == DT then return { ["$dt"] = v.UnixTimestampMillis } end
	if mt == R3 then local a, b = rawget(v, "__min"), rawget(v, "__max"); return { ["$r3"] = { { a.X, a.Y, a.Z }, { b.X, b.Y, b.Z } } } end
	if mt == R3I then local a, b = v.Min, v.Max; return { ["$r3i"] = { { a.X, a.Y, a.Z }, { b.X, b.Y, b.Z } } } end
	if mt == RN or mt == ET then return nil end
	if type(v) == "table" then
		local out = {}
		for k, x in pairs(v) do out[k] = marshal(x) end
		return out
	end
	return v
end

local function unmarshal(v)
	if type(v) ~= "table" then return v end
	if v["$i"] ~= nil then return proxy(v["$i"]) end
	-- A plain table (no "$" key, as most replies are): its fields, without the 30 lookups below.
	local tagged = false
	for k in pairs(v) do
		if type(k) == "string" and string.byte(k, 1) == 36 then tagged = true break end
	end
	if not tagged then
		local out = {}
		for k, x in pairs(v) do out[k] = type(x) == "table" and unmarshal(x) or x end
		return out
	end
	if v["$v3"] then return v3(table.unpack(v["$v3"])) end
	if v["$cf"] then return cf(v["$cf"]) end
	if v["$c3"] then return c3(table.unpack(v["$c3"])) end
	if v["$bc"] then return bc(v["$bc"]) end
	if v["$enum"] then
		local enumName, name = v["$enum"]:match("^(%w+)%.(.+)$")
		if name == nil or name == "" or tonumber(name) then return enumItem(enumName, v.v) end
		return makeItem(enumType(enumName), name, v.v)
	end
	if v["$ud2"] then return udim2(table.unpack(v["$ud2"])) end
	if v["$ud"] then return udim(table.unpack(v["$ud"])) end
	if v["$v2"] then return v2(table.unpack(v["$v2"])) end
	if v["$v2i"] then return Vector2int16.new(table.unpack(v["$v2i"])) end
	if v["$v3i"] then return Vector3int16.new(table.unpack(v["$v3i"])) end
	if v["$nr"] then return NumberRange.new(v["$nr"][1], v["$nr"][2]) end
	if v["$ns"] then
		local points = {}
		for i, k in ipairs(v["$ns"]) do points[i] = NumberSequenceKeypoint.new(k[1], k[2], k[3]) end
		if #points < 2 then return NumberSequence.new(points[1] and points[1].Value or 0) end
		return NumberSequence.new(points)
	end
	if v["$cs"] then
		local points = {}
		for i, k in ipairs(v["$cs"]) do points[i] = ColorSequenceKeypoint.new(k[1], c3(k[2], k[3], k[4])) end
		if #points < 2 then return ColorSequence.new(points[1] and points[1].Value or c3(1, 1, 1)) end
		return ColorSequence.new(points)
	end
	if v["$rect"] then local r = v["$rect"]; return Rect.new(r[1], r[2], r[3], r[4]) end
	if v["$ray"] then local r = v["$ray"]; return Ray.new(v3(table.unpack(r[1])), v3(table.unpack(r[2]))) end
	if v["$font"] then
		local f = v["$font"]
		local weight = enumItem("FontWeight", f[2])
		return Font.new(f[1], weight, f[3])
	end
	if v["$pp"] then local p = v["$pp"]; return PhysicalProperties.new(p[1], p[2], p[3], p[4], p[5]) end
	if v["$faces"] then local f = setmetatable({}, FC); for k, x in pairs(v["$faces"]) do f[k] = x end; return f end
	if v["$axes"] then local a = setmetatable({}, AX); for k, x in pairs(v["$axes"]) do a[k] = x end; return a end
	if v["$dt"] then return dt(v["$dt"]) end
	if v["$r3"] then local r = v["$r3"]; return Region3.new(v3(table.unpack(r[1])), v3(table.unpack(r[2]))) end
	if v["$r3i"] then local r = v["$r3i"]; return Region3int16.new(Vector3int16.new(table.unpack(r[1])), Vector3int16.new(table.unpack(r[2]))) end
	if v["$vox"] then
		-- Terrain voxels (ReadVoxels): [x][y][z] arrays with a Size field.
		local d = v["$vox"]
		local sx, sy, sz = d.size[1], d.size[2], d.size[3]
		local values, isMaterial, i = d.v, d.material, 0
		local out = { Size = v3(sx, sy, sz) }
		for x = 1, sx do
			local plane = {}
			out[x] = plane
			for y = 1, sy do
				local row = {}
				plane[y] = row
				for z = 1, sz do
					i += 1
					row[z] = isMaterial and enumItem("Material", values[i]) or values[i]
				end
			end
		end
		return out
	end
	local out = {}
	for k, x in pairs(v) do out[k] = unmarshal(x) end
	return out
end

local stopScript -- defined with the scheduler
function __rpc(request)
	local reply = json.decode(__host_call("C" .. json.encode(marshal(request))))
	-- Scripts this request removed from the game stop now, before any other
	-- thread resumes (a removed model's loop must not run once more).
	if reply.k then for _, id in ipairs(reply.k) do stopScript(id) end end
	if not reply.ok then error(reply.e, 3) end
	return unmarshal(reply.v)
end

local function packArgs(...)
	local n = select("#", ...)
	local args = { ... }
	local out = {}
	for i = 1, n do out[i] = marshal(args[i]) end
	return out, n
end

-- Scheduler -----------------------------------------------------------------
local waiting = {} -- { thread, resumeAt, started }
local now = os.clock()
local started = now

local logHistory = {}
local logListeners = {} -- filled once LogService exists
local function report(level, text)
	__host_send("P" .. json.encode({ level = level, text = text }))
	local messageType = level == "error" and 3 or level == "warn" and 2 or 0
	table.insert(logHistory, { message = text, messageType = messageType, timestamp = os.time() })
	if #logHistory > 1000 then table.remove(logHistory, 1) end
	for _, fn in ipairs(logListeners) do fn(text, messageType) end
end

-- Script ownership: every thread and connection remembers the script run
-- that started it ({ id, stopped }). When a script leaves the places scripts
-- run in (Node sends "K"), its threads are dropped instead of resumed and its
-- connections are disconnected; a copy put back starts a fresh run.
local threadOwner = setmetatable({}, { __mode = "k" })
local scriptRuns = {} -- script id -> current run
local function currentOwner() return threadOwner[coroutine.running()] end
local threadFn = setmetatable({}, { __mode = "k" }) -- thread -> the function it runs (the "[profile]" line's name for it)
local function newThread(fn, owner)
	local thread = coroutine.create(fn)
	threadOwner[thread] = owner or currentOwner()
	threadFn[thread] = fn
	return thread
end
-- Time each script's threads took in this step (inclusive), for the "[profile]" line a slow step prints.
local stepTimes = {}
-- And over a window (the "[profile] 30 s" line, every 30 s when the scripts used 5% of the time or more): which scripts' threads used it.
local windowTimes, windowRuns, windowStart, windowCpu = {}, {}, nil, 0
local PRELUDE_SOURCE = debug.info(1, "s")
local lastSlowResume = {} -- thread name -> when its last slow-resume line was
local function resume(thread, ...)
	local owner = threadOwner[thread]
	if owner and owner.stopped then return end
	local t0 = os.clock()
	-- A thread no script owns: named by where it waits (its yield point), so a slow step's "[profile]" can find it.
	local where = nil
	if not (owner and owner.name) and coroutine.status(thread) == "suspended" then
		local source, line = debug.info(thread, 1, "sl")
		if not source and threadFn[thread] then source, line = debug.info(threadFn[thread], "sl") end
		if source then where = source .. ":" .. tostring(line) end
		-- waiting inside the prelude (Signal:wait, task.wait): name the game script frame that called it
		if source == PRELUDE_SOURCE then
			local found = 0
			for level = 2, 20 do
				local s2, l2 = debug.info(thread, level, "sl")
				if not s2 then break end
				if s2 ~= PRELUDE_SOURCE and s2 ~= "[C]" then
					where = where .. " < " .. s2 .. ":" .. tostring(l2)
					found += 1
					if found >= 10 then break end
				end
			end
		end
	end
	local ok, err = coroutine.resume(thread, ...)
	local name = owner and owner.name or ("? " .. tostring(where or ""))
	local took = os.clock() - t0
	-- one resume over half a second: where it went on to wait (at most one such line per 30 s per name)
	if took > 0.5 and ok and coroutine.status(thread) == "suspended" and os.clock() - (lastSlowResume[name] or -100) > 30 then
		lastSlowResume[name] = os.clock()
		local stops = {}
		for level = 1, 12 do
			local s2, l2, n2 = debug.info(thread, level, "sln")
			if not s2 then break end
			if s2 ~= "[C]" then table.insert(stops, s2 .. ":" .. tostring(l2) .. (n2 and n2 ~= "" and (" " .. n2) or "")) end
		end
		report("warn", string.format("[profile] one resume took %.2f s: %s, now waiting at %s", took, name, table.concat(stops, " < ")))
	end
	stepTimes[name] = (stepTimes[name] or 0) + took
	windowTimes[name] = (windowTimes[name] or 0) + took
	windowRuns[name] = (windowRuns[name] or 0) + 1
	if not ok then
		-- A dead thread has no traceback: name the script that started it.
		local trace = debug.traceback(thread)
		if not trace:find("%S") and owner and owner.name then trace = "(a thread of " .. owner.name .. ")" end
		report("error", tostring(err) .. "\n" .. trace)
	end
end
-- The scheduler waking a thread it was asked to (a wait() ending, a signal a
-- thread waits on): a thread closed meanwhile (coroutine.close, task.cancel)
-- is left alone, as on Roblox. GOATED(ECH)'s chat closes its typing-bubble
-- thread while that waits in task.wait(0.4).
local function wake(thread, ...)
	if coroutine.status(thread) == "dead" then return end
	resume(thread, ...)
end

local function wait(t)
	t = math.max(tonumber(t) or 0, 1 / 30)
	local thread = coroutine.running()
	table.insert(waiting, { thread = thread, at = now + t, since = now })
	return coroutine.yield()
end

local function spawnFn(fn, ...)
	local thread = newThread(fn)
	local args = table.pack(...)
	table.insert(waiting, { thread = thread, at = now, since = now, args = args })
	return thread
end

local function delay(t, fn, ...)
	local args = table.pack(...)
	return spawnFn(function()
		wait(t)
		fn(table.unpack(args, 1, args.n))
	end)
end

local lastStep = now
local runService -- set below
function __step(clock)
	local stepStarted = os.clock()
	local dt = clock - lastStep
	lastStep = clock
	now = clock
	-- One pass, in order (it was table.remove/insert per due thread: quadratic, and OHIO's map setup leaves a
	-- delay(0, ...) per part, 130,000 threads, so each step took seconds and then minutes).
	local due, keep = {}, {}
	for i = 1, #waiting do
		local w = waiting[i]
		if w.at <= now then due[#due + 1] = w else keep[#keep + 1] = w end
	end
	waiting = keep
	for _, w in ipairs(due) do
		if w.args then
			wake(w.thread, table.unpack(w.args, 1, w.args.n))
		else
			wake(w.thread, now - w.since, now - started)
		end
	end
	if runService then
		runService.Stepped:Fire(now - started, dt)
		runService.PreSimulation:Fire(dt)
		runService.PostSimulation:Fire(dt)
		runService.Heartbeat:Fire(dt)
	end
	-- A step over 0.3 s: which scripts' threads took the time (inclusive), and how many threads wait.
	local total = os.clock() - stepStarted
	if total > 0.3 then
		local list = {}
		for name, t in pairs(stepTimes) do table.insert(list, { name, t }) end
		table.sort(list, function(a, b) return a[2] > b[2] end)
		local parts = {}
		for i = 1, math.min(6, #list) do table.insert(parts, string.format("%s %.2f s", list[i][1], list[i][2])) end
		report("warn", string.format("[profile] step %.1f s, %d resumed, %d waiting: %s", total, #due, #waiting, table.concat(parts, ", ")))
	end
	stepTimes = {}
	windowCpu += total
	windowStart = windowStart or clock
	if clock - windowStart >= 30 then
		local span = clock - windowStart
		if windowCpu >= span * 0.05 then
			local list = {}
			for name, t in pairs(windowTimes) do table.insert(list, { name, t, windowRuns[name] or 0 }) end
			table.sort(list, function(a, b) return a[2] > b[2] end)
			local parts = {}
			for i = 1, math.min(25, #list) do table.insert(parts, string.format("%s %.1f%% (%d runs)", list[i][1], list[i][2] / span * 100, list[i][3])) end
			report("warn", string.format("[profile] %.0f s: the scripts' steps took %.0f%% of the time: %s", span, windowCpu / span * 100, table.concat(parts, ", ")))
		end
		windowTimes, windowRuns, windowStart, windowCpu = {}, {}, clock, 0
	end
end

-- Signals ---------------------------------------------------------------------
local Signal = {}
Signal.__index = Signal
local function signal(instance, event)
	return setmetatable({ instance = instance, event = event }, Signal)
end
local connectionOwner = {} -- connection id -> run
function stopScript(id)
	local run = scriptRuns[id]
	if not run then return end
	run.stopped = true
	scriptRuns[id] = nil
	for c, owner in pairs(connectionOwner) do
		if owner == run then
			connections[c] = nil
			connectionOwner[c] = nil
			__rpc({ op = "disconnect", c = c })
		end
	end
end
function Signal:connect(fn)
	local reply = __rpc({ op = "connect", id = self.instance.__id, event = self.event })
	connections[reply] = fn
	connectionOwner[reply] = currentOwner()
	return { disconnect = function() connections[reply] = nil; __rpc({ op = "disconnect", c = reply }) end,
		Disconnect = function() connections[reply] = nil; __rpc({ op = "disconnect", c = reply }) end }
end
Signal.Connect = Signal.connect
function Signal:wait()
	local thread = coroutine.running()
	local connection
	connection = self:connect(function(...)
		connection.disconnect()
		wake(thread, ...)
	end)
	return coroutine.yield()
end
Signal.Wait = Signal.wait
function Signal:Once(fn)
	local connection
	connection = self:connect(function(...)
		connection.disconnect()
		fn(...)
	end)
	return connection
end

-- Signals that live entirely in Luau (services implemented here).
local LuaSignal = {}
LuaSignal.__index = LuaSignal
local function luaSignal() return setmetatable({ handlers = {} }, LuaSignal) end
function LuaSignal:Connect(fn)
	local handler = { fn = fn, connected = true, owner = currentOwner() }
	table.insert(self.handlers, handler)
	local c = { Connected = true }
	function c.Disconnect() handler.connected = false; c.Connected = false end
	c.disconnect = c.Disconnect
	return c
end
LuaSignal.connect = LuaSignal.Connect
function LuaSignal:Once(fn)
	local c
	c = self:Connect(function(...) c.Disconnect(); fn(...) end)
	return c
end
function LuaSignal:Wait()
	local thread = coroutine.running()
	local c
	c = self:Connect(function(...) c.Disconnect(); wake(thread, ...) end)
	return coroutine.yield()
end
LuaSignal.wait = LuaSignal.Wait
function LuaSignal:Fire(...)
	-- Handlers connected while firing (a Wait() loop reconnecting) run on the
	-- next Fire, not this one: iterate a snapshot, not the live list.
	local live = {}
	for _, h in ipairs(self.handlers) do if h.connected then table.insert(live, h) end end
	self.handlers = table.clone(live)
	for _, h in ipairs(live) do
		if h.connected and not (h.owner and h.owner.stopped) then resume(newThread(h.fn, h.owner), ...) end
	end
end

-- Instance proxies -----------------------------------------------------------------
local localMethods = {}
local callbacks = {} -- instance id -> { [property] = function } (OnInvoke, OnServerInvoke, ...)
function localMethods.Invoke(self, ...)
	local fn = callbacks[self.__id] and callbacks[self.__id].OnInvoke
	-- As on Roblox, a call made before OnInvoke is set waits for it. GOATED(ECH)
	-- stops the previous animation through its OnStopCall:Invoke(); an animation
	-- switched away from before its control script ran threw here, the error went
	-- back to the menu's click handler, and its debounce stayed set: no animation
	-- could be started until rejoining.
	while not fn do
		wait()
		fn = callbacks[self.__id] and callbacks[self.__id].OnInvoke
	end
	return fn(...)
end
local invokeResults = {}
function localMethods.InvokeClient(self, player, ...)
	local args, n = packArgs(player, ...)
	local token = __rpc({ op = "call", id = self.__id, method = "InvokeClient", args = args, n = n })
	while not invokeResults[token] do wait() end
	local result = invokeResults[token]
	invokeResults[token] = nil
	if not result.ok then error(result.error, 2) end
	local values = unmarshal(result.values or {})
	return table.unpack(values, 1, #(result.values or {}))
end
function localMethods.GetPropertyChangedSignal(self, property)
	local changed = signal(self, "Changed")
	local filtered = {}
	function filtered.Connect(_, fn)
		return changed:Connect(function(name) if name == property then fn() end end)
	end
	filtered.connect = filtered.Connect
	function filtered.Wait()
		while changed:Wait() ~= property do end
	end
	filtered.Once = function(_, fn)
		local c
		c = filtered.Connect(nil, function() c.Disconnect(); fn() end)
		return c
	end
	return filtered
end
function localMethods.WaitForChild(self, name, timeout)
	local deadline = timeout and now + timeout
	while true do
		local child = __rpc({ op = "call", id = self.__id, method = "FindFirstChild", args = { name }, n = 1 })
		if child then return child end
		if deadline and now >= deadline then return nil end
		wait(0.05)
	end
end
localMethods.waitForChild = localMethods.WaitForChild
function localMethods.GetAttributeChangedSignal(self, attribute)
	local changed = signal(self, "AttributeChanged")
	local filtered = {}
	function filtered.Connect(_, fn)
		return changed:Connect(function(name) if name == attribute then fn() end end)
	end
	filtered.connect = filtered.Connect
	function filtered.Wait() while changed:Wait() ~= attribute do end end
	filtered.Once = function(_, fn)
		local c
		c = filtered.Connect(nil, function() c.Disconnect(); fn() end)
		return c
	end
	return filtered
end
-- Animation tracks on the server: the game server has no animator, so tracks
-- keep their state and fire their events (Stopped, Ended) but don't move parts.
function localMethods.LoadAnimation(self, animation)
	local track = { Animation = animation, IsPlaying = false, Length = 0, Speed = 1, WeightCurrent = 0, WeightTarget = 1, TimePosition = 0,
		Looped = false, Priority = Enum.AnimationPriority.Core, Name = animation and animation.Name or "Animation",
		Stopped = luaSignal(), Ended = luaSignal(), DidLoop = luaSignal(), KeyframeReached = luaSignal() }
	local markers = {}
	function track.Play(t, fadeTime, weight, speed)
		t.IsPlaying = true
		t.Speed = speed or t.Speed
		t.WeightTarget = weight or 1
	end
	function track.Stop(t)
		if not t.IsPlaying then return end
		t.IsPlaying = false
		t.Stopped:Fire()
		spawnFn(function() t.Ended:Fire() end)
	end
	function track.AdjustSpeed(t, speed) t.Speed = speed or 1 end
	function track.AdjustWeight(t, weight) t.WeightTarget = weight or 1 end
	function track.GetMarkerReachedSignal(_, name) markers[name] = markers[name] or luaSignal(); return markers[name] end
	function track.GetTimeOfKeyframe() return 0 end
	function track.Destroy(t) t:Stop() end
	track.play, track.stop = track.Play, track.Stop
	return track
end
function localMethods.GetPlayingAnimationTracks() return {} end
-- game:BindToClose(fn): kept; the server stops without a shutdown phase.
local closeHandlers = {}
function localMethods.BindToClose(_, fn) table.insert(closeHandlers, fn) end

-- Methods every Instance has: on Roblox the name is the method whatever children there are, so no "index" request
-- is needed to learn it (it halved the cost of a call like part:FindFirstChild("x")).
local INSTANCE_METHODS = {}
for _, name in ipairs({ "ClearAllChildren", "Clone", "Destroy", "FindFirstAncestor", "FindFirstAncestorOfClass",
	"FindFirstAncestorWhichIsA", "FindFirstChild", "FindFirstChildOfClass", "FindFirstChildWhichIsA", "FindFirstDescendant",
	"GetAttribute", "GetAttributes", "GetChildren", "GetDescendants", "GetFullName", "IsA", "IsAncestorOf", "IsDescendantOf",
	"SetAttribute", "GetTags", "HasTag", "AddTag", "RemoveTag" }) do INSTANCE_METHODS[name] = true end

IM.__index = function(self, k)
	if k == "__id" then return rawget(self, "__id") end
	if localMethods[k] then return localMethods[k] end
	local cbs = callbacks[rawget(self, "__id")]
	if cbs and cbs[k] then return cbs[k] end
	local reply = INSTANCE_METHODS[k] and { kind = "method" } or __rpc({ op = "index", id = self.__id, k = k })
	if reply.kind == "method" then
		return function(target, ...)
			local args, n = packArgs(...)
			local request = { op = "call", id = (target or self).__id, method = k, args = args, n = n }
			local result = __rpc(request)
			-- The host is still getting what the call needs from Roblox (a
			-- catalog item for InsertService:LoadAsset, a user for
			-- Players:GetUserIdFromNameAsync): this thread waits and asks
			-- again, as the call yields on Roblox. The host decides when it
			-- has failed.
			while type(result) == "table" and getmetatable(result) == nil and rawget(result, "$wait") do
				wait(0.1)
				result = __rpc(request)
			end
			if type(result) == "table" and getmetatable(result) == nil and rawget(result, "$tuple") then
				local values = rawget(result, "$tuple")
				return table.unpack(values, 1, rawget(result, "n") or #values)
			end
			return result
		end
	end
	if reply.kind == "event" then return signal(self, k) end
	return reply.v
end
IM.__newindex = function(self, k, v)
	if type(v) == "function" then
		callbacks[self.__id] = callbacks[self.__id] or {}
		callbacks[self.__id][k] = v
		__rpc({ op = "setcb", id = self.__id, k = k })
		return
	end
	__rpc({ op = "set", id = self.__id, k = k, v = v })
end
IM.__tostring = function(self) return __rpc({ op = "index", id = self.__id, k = "Name" }).v end
IM.__eq = function(a, b) return a.__id == b.__id end

function Instance.new(className, parent)
	local instance = __rpc({ op = "new", className = className })
	if parent then instance.Parent = parent end
	return instance
end

---------------------------------------------------------------------------
-- Services implemented in Luau

runService = {
	Heartbeat = luaSignal(), Stepped = luaSignal(), RenderStepped = luaSignal(),
	PreSimulation = luaSignal(), PostSimulation = luaSignal(),
	IsServer = function() return true end, IsClient = function() return false end,
	IsStudio = function() return false end, IsRunning = function() return true end,
	IsRunMode = function() return true end,
}
luaServices.RunService = runService

local logService = { MessageOut = luaSignal(), ClassName = "LogService", Name = "LogService" }
function logService.GetLogHistory()
	local out = {}
	for i, entry in ipairs(logHistory) do
		out[i] = { message = entry.message, messageType = enumItem("MessageType", entry.messageType), timestamp = entry.timestamp }
	end
	return out
end
table.insert(logListeners, function(text, messageType)
	logService.MessageOut:Fire(text, enumItem("MessageType", messageType))
end)
luaServices.LogService = logService

-- Debris:AddItem, on the real Debris service (so game.Debris, GetService("Debris") and a folder parented to it all work;
-- only Debris has an AddItem in Roblox).
function localMethods.AddItem(_, instance, lifetime)
	delay(lifetime or 10, function() pcall(function() instance:Destroy() end) end)
end
localMethods.addItem = localMethods.AddItem

-- MessagingService within this one server (no messages between servers yet): SubscribeAsync's callback gets what
-- PublishAsync sends on its topic, { Data = message, Sent = time }. OHIO subscribes for its shutdown messages.
do
	local topics = {}
	local messaging = {}
	function messaging.SubscribeAsync(_, topic, callback)
		topic = tostring(topic)
		topics[topic] = topics[topic] or {}
		local entry = { callback = callback }
		table.insert(topics[topic], entry)
		local connection = { Connected = true }
		function connection.Disconnect(self)
			self.Connected = false
			for i, e in ipairs(topics[topic] or {}) do if e == entry then table.remove(topics[topic], i) break end end
		end
		connection.disconnect = connection.Disconnect
		return connection
	end
	function messaging.PublishAsync(_, topic, message)
		for _, e in ipairs(table.clone(topics[tostring(topic)] or {})) do
			spawnFn(function() e.callback({ Data = message, Sent = os.time() }) end)
		end
	end
	messaging.subscribeAsync, messaging.publishAsync = messaging.SubscribeAsync, messaging.PublishAsync
	luaServices.MessagingService = messaging
end

luaServices.HttpService = {
	HttpEnabled = false,
	JSONEncode = function(_, v) return json.encode(marshal(v)) end,
	JSONDecode = function(_, text) return json.decode(text) end,
	GenerateGUID = function(_, braces)
		local guid = string.gsub("xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx", "[xy]", function(c)
			local v = c == "x" and math.random(0, 15) or math.random(8, 11)
			return string.format("%X", v)
		end)
		return braces == false and guid or "{" .. guid .. "}"
	end,
	UrlEncode = function(_, text) return (text:gsub("[^%w%-_%.~]", function(c) return string.format("%%%02X", c:byte()) end)) end,
	GetAsync = function() error("Http requests are not enabled. Enable via game settings", 2) end,
	PostAsync = function() error("Http requests are not enabled. Enable via game settings", 2) end,
	RequestAsync = function() error("Http requests are not enabled. Enable via game settings", 2) end,
}

-- DataStores: kept in the host.
local function dataStore(kind, name, scope)
	local store = {}
	local function call(op, key, value) return __rpc({ op = "datastore", kind = kind, name = name, scope = scope or "global", action = op, key = tostring(key), value = value }) end
	function store.GetAsync(_, key) return call("get", key) end
	function store.SetAsync(_, key, value) call("set", key, value) end
	function store.RemoveAsync(_, key) local old = call("get", key); call("set", key, nil); return old end
	function store.IncrementAsync(_, key, delta)
		local value = (tonumber(call("get", key)) or 0) + (delta or 1)
		call("set", key, value)
		return value
	end
	function store.GetSortedAsync(_, ascending, pageSize)
		local entries = __rpc({ op = "datastore", kind = kind, name = name, scope = scope or "global", action = "sorted", ascending = ascending, pageSize = pageSize })
		local pages = { IsFinished = true }
		function pages.GetCurrentPage() return entries end
		function pages.AdvanceToNextPageAsync() entries = {} end
		return pages
	end
	function store.UpdateAsync(_, key, fn)
		local value = fn(call("get", key))
		if value ~= nil then call("set", key, value) end
		return value
	end
	return store
end
luaServices.DataStoreService = {
	GetDataStore = function(_, name, scope) return dataStore("standard", name, scope) end,
	GetGlobalDataStore = function() return dataStore("standard", "global", "global") end,
	GetOrderedDataStore = function(_, name, scope) return dataStore("ordered", name, scope) end,
}

local tagSignals = { added = {}, removed = {} }
local function tagSignal(kind, tag)
	tagSignals[kind][tag] = tagSignals[kind][tag] or luaSignal()
	return tagSignals[kind][tag]
end
luaServices.CollectionService = {
	AddTag = function(_, instance, tag)
		if not instance:HasTag(tag) then instance:AddTag(tag); tagSignal("added", tag):Fire(instance) end
	end,
	RemoveTag = function(_, instance, tag)
		if instance:HasTag(tag) then instance:RemoveTag(tag); tagSignal("removed", tag):Fire(instance) end
	end,
	HasTag = function(_, instance, tag) return instance:HasTag(tag) end,
	GetTags = function(_, instance) return instance:GetTags() end,
	GetTagged = function(_, tag) return __rpc({ op = "tagged", tag = tag }) end,
	GetAllTags = function() return __rpc({ op = "tagged" }) end,
	GetInstanceAddedSignal = function(_, tag) return tagSignal("added", tag) end,
	GetInstanceRemovedSignal = function(_, tag) return tagSignal("removed", tag) end,
}

local EASING = {
	Linear = function(t) return t end,
	Sine = function(t) return 1 - math.cos(t * math.pi / 2) end,
	Quad = function(t) return t * t end,
	Cubic = function(t) return t * t * t end,
	Quart = function(t) return t ^ 4 end,
	Quint = function(t) return t ^ 5 end,
	Exponential = function(t) return t == 0 and 0 or 2 ^ (10 * t - 10) end,
	Circular = function(t) return 1 - math.sqrt(1 - t * t) end,
	Back = function(t) return 2.70158 * t ^ 3 - 1.70158 * t * t end,
}
local function ease(info, t)
	local fn = EASING[info.EasingStyle.Name] or EASING.Quad
	local direction = info.EasingDirection.Name
	if direction == "In" then return fn(t) end
	if direction == "Out" then return 1 - fn(1 - t) end
	return t < 0.5 and fn(t * 2) / 2 or 1 - fn((1 - t) * 2) / 2
end
local function lerp(a, b, t)
	if type(a) == "number" then return a + (b - a) * t end
	local mt = getmetatable(a)
	if mt == V3 or mt == C3 or mt == CF then return a:Lerp(b, t) end
	if mt == UD2 then
		return udim2(a.X.Scale + (b.X.Scale - a.X.Scale) * t, a.X.Offset + (b.X.Offset - a.X.Offset) * t,
			a.Y.Scale + (b.Y.Scale - a.Y.Scale) * t, a.Y.Offset + (b.Y.Offset - a.Y.Offset) * t)
	end
	return t < 1 and a or b
end
luaServices.TweenService = {
	Create = function(_, instance, info, goals)
		local tween = { Instance = instance, TweenInfo = info, PlaybackState = Enum.PlaybackState.Begin, Completed = luaSignal() }
		local token = 0
		function tween.Play(self)
			token += 1
			local mine = token
			self.PlaybackState = Enum.PlaybackState.Playing
			spawnFn(function()
				if info.DelayTime > 0 then wait(info.DelayTime) end
				local from = {}
				for k in pairs(goals) do from[k] = instance[k] end
				local t0 = now
				while mine == token do
					local a = info.Time > 0 and math.min(1, (now - t0) / info.Time) or 1
					local e = ease(info, a)
					for k, goal in pairs(goals) do instance[k] = a >= 1 and goal or lerp(from[k], goal, e) end
					if a >= 1 then break end
					wait(1 / 30)
				end
				if mine == token then
					self.PlaybackState = Enum.PlaybackState.Completed
					self.Completed:Fire(Enum.PlaybackState.Completed)
				end
			end)
		end
		function tween.Cancel(self)
			token += 1
			self.PlaybackState = Enum.PlaybackState.Cancelled
			self.Completed:Fire(Enum.PlaybackState.Cancelled)
		end
		function tween.Pause(self) token += 1; self.PlaybackState = Enum.PlaybackState.Paused end
		-- A Tween is an Instance: scripts destroy it once it completed.
		function tween.Destroy(self) token += 1 end
		tween.ClassName, tween.Name = "Tween", "Tween"
		function tween.IsA(_, className) return className == "Tween" or className == "TweenBase" or className == "Instance" end
		tween.play, tween.cancel, tween.destroy = tween.Play, tween.Cancel, tween.Destroy
		return tween
	end,
	GetValue = function(_, alpha, style, direction) return ease({ EasingStyle = style, EasingDirection = direction }, alpha) end,
}

-- Platform services a private server has no backend for: answers as if
-- nothing is owned or available, so games run on.
local function noop() end
local function no() return false end
luaServices.ContentProvider = {
	BaseUrl = "http://www.roblox.com/", RequestQueueSize = 0,
	Preload = noop, PreloadAsync = noop, ClearContent = noop, SetBaseUrl = noop,
}
luaServices.GamePassService = { PlayerHasPass = no }
-- Pathfinding: straight-line paths (no navmesh yet; characters walk through
-- obstacles). Old API: ComputeRawPathAsync / ComputeSmoothPathAsync +
-- GetPointCoordinates; new API: CreatePath + ComputeAsync + GetWaypoints.
do
	local function line(from, to, spacing)
		local points = {}
		local distance = (to - from).Magnitude
		local steps = math.max(1, math.ceil(distance / (spacing or 4)))
		for i = 1, steps do points[i] = from:Lerp(to, i / steps) end
		return points
	end
	local function rawPath(from, to, maxDistance)
		local tooFar = maxDistance and (to - from).Magnitude > maxDistance
		local points = line(from, to)
		return {
			Status = tooFar and Enum.PathStatus.ClosestOutOfRange or Enum.PathStatus.Success,
			GetPointCoordinates = function() return points end,
			CheckOcclusionAsync = function() return -1 end,
		}
	end
	luaServices.PathfindingService = {
		EmptyCutoff = 0.16,
		ComputeRawPathAsync = function(_, from, to, maxDistance) return rawPath(from, to, maxDistance) end,
		ComputeSmoothPathAsync = function(_, from, to, maxDistance) return rawPath(from, to, maxDistance) end,
		FindPathAsync = function(_, from, to)
			local path = rawPath(from, to)
			path.GetWaypoints = function()
				local out = {}
				for i, p in ipairs(path.GetPointCoordinates()) do out[i] = { Position = p, Action = Enum.PathWaypointAction.Walk, Label = "" } end
				return out
			end
			return path
		end,
		CreatePath = function()
			local path = { Status = Enum.PathStatus.NoPath, Blocked = luaSignal(), Unblocked = luaSignal() }
			local points = {}
			function path.ComputeAsync(_, from, to) points = line(from, to); path.Status = Enum.PathStatus.Success end
			function path.GetWaypoints()
				local out = {}
				for i, p in ipairs(points) do out[i] = { Position = p, Action = Enum.PathWaypointAction.Walk, Label = "" } end
				return out
			end
			path.CheckOcclusionAsync = function() return -1 end
			path.Destroy = function() end
			return path
		end,
	}
end
-- Collision groups: the clients simulate physics, so the groups go to them in Workspace.CollisionGroupData (as on
-- Roblox, where a group a server script registers reaches the clients that way). Without it a client script's
-- PhysicsService:GetCollisionGroupId("<a group the server made>") errors "Collision group not found" (OHIO's
-- character setup stopped there: no camera, no controls). Sent only after PhysicsService:ReggieReplicateGroups()
-- (tools/server-scripts/ohio): GOATED(ECH)'s own "Players" group would make players pass through each other there,
-- which its Collide button already decides.
do
	local list = nil -- { { id, name, mask } }, by id
	local replicate = false
	local groupError = nil
	local function load()
		if list then return end
		list = {}
		pcall(function()
			-- u8 version 1, count, then per group: id, 4, u32 mask (little endian), name length, name
			local raw = __rpc({ op = "call", id = 0, method = "GetService", args = { "Workspace" }, n = 1 }).CollisionGroupData
			if type(raw) ~= "string" or raw == "" then return end
			local b = {}
			for _, c in utf8.codes(raw) do table.insert(b, c) end
			local i = 3
			for _ = 1, b[2] or 0 do
				local id, size = b[i], b[i + 1]
				local mask = b[i + 2] + b[i + 3] * 256 + b[i + 4] * 65536 + b[i + 5] * 16777216
				local len = b[i + 2 + size]
				local name = {}
				for k = 1, len do name[k] = string.char(b[i + 2 + size + k]) end
				table.insert(list, { id = id, name = table.concat(name), mask = mask })
				i += 3 + size + len
			end
		end)
		local hasDefault = false
		for _, g in ipairs(list) do if g.id == 0 then hasDefault = true end end
		if not hasDefault then table.insert(list, 1, { id = 0, name = "Default", mask = 0xFFFFFFFF }) end
	end
	local function find(name)
		load()
		for _, g in ipairs(list) do if g.name == name then return g end end
		return nil
	end
	local function byId(id)
		load()
		for _, g in ipairs(list) do if g.id == id then return g end end
		return nil
	end
	local function byte(out, v)
		-- non-ASCII bytes as the characters U+0080..U+00FF: the property is a binary string the host sends byte for byte
		table.insert(out, v >= 128 and utf8.char(v) or string.char(v))
	end
	local function publish()
		if not replicate then return end
		table.sort(list, function(a, b) return a.id < b.id end)
		local out = {}
		byte(out, 1); byte(out, #list)
		for _, g in ipairs(list) do
			byte(out, g.id); byte(out, 4)
			for k = 0, 3 do byte(out, bit32.extract(g.mask, k * 8, 8)) end
			byte(out, #g.name)
			for k = 1, #g.name do byte(out, g.name:byte(k)) end
		end
		local ok, err = pcall(function() __rpc({ op = "call", id = 0, method = "GetService", args = { "Workspace" }, n = 1 }).CollisionGroupData = table.concat(out) end)
		if not ok then groupError = tostring(err) end
	end
	local function register(name)
		name = tostring(name)
		local g = find(name)
		if g then return g.id end
		local used = {}
		for _, x in ipairs(list) do used[x.id] = true end
		local id = 1
		while used[id] do id += 1 end
		if id > 31 then error("Could not create collision group, one with that name already exists or the max number of groups has been reached") end
		table.insert(list, { id = id, name = name, mask = 0xFFFFFFFF })
		publish()
		return id
	end
	local function get(name)
		local g = find(tostring(name))
		if not g then error("Collision group not found") end
		return g
	end
	local function setCollidable(a, b, collide)
		local ga, gb = get(a), get(b)
		local function apply(g, other)
			if collide then g.mask = bit32.bor(g.mask, bit32.lshift(1, other.id))
			else g.mask = bit32.band(g.mask, bit32.bnot(bit32.lshift(1, other.id))) end
		end
		apply(ga, gb); apply(gb, ga)
		publish()
	end
	local function remove(name)
		load()
		for i, g in ipairs(list) do
			if g.name == name and g.id ~= 0 then table.remove(list, i); publish(); return end
		end
	end
	local function entry(g) return { name = g.name, id = g.id, mask = bit32.band(g.mask, 0xFFFFFFFF) } end
	luaServices.PhysicsService = {
		CreateCollisionGroup = function(_, name) return register(name) end,
		RegisterCollisionGroup = function(_, name) register(name) end,
		RemoveCollisionGroup = function(_, name) remove(name) end,
		UnregisterCollisionGroup = function(_, name) remove(name) end,
		RenameCollisionGroup = function(_, from, to) local g = find(from); if g and g.id ~= 0 then g.name = tostring(to); publish() end end,
		CollisionGroupSetCollidable = function(_, a, b, collide) setCollidable(a, b, collide) end,
		CollisionGroupsAreCollidable = function(_, a, b)
			local ga, gb = get(a), get(b)
			return bit32.btest(ga.mask, bit32.lshift(1, gb.id))
		end,
		IsCollisionGroupRegistered = function(_, name) return find(tostring(name)) ~= nil end,
		SetPartCollisionGroup = function(_, part, name) get(name); part.CollisionGroup = name end,
		GetCollisionGroupName = function(_, id) local g = byId(id); return g and g.name or "" end,
		GetCollisionGroupId = function(_, name) return get(name).id end,
		GetCollisionGroups = function() load(); local out = {} for _, g in ipairs(list) do table.insert(out, entry(g)) end return out end,
		GetRegisteredCollisionGroups = function() load(); local out = {} for _, g in ipairs(list) do table.insert(out, entry(g)) end return out end,
		GetMaxCollisionGroups = function() return 32 end,
		ReggieReplicateGroups = function() replicate = true; load(); publish() end,
		ReggieGroupError = function() return groupError end,
	}
end
luaServices.MarketplaceService = {
	UserOwnsGamePassAsync = no, PlayerOwnsAsset = no, PlayerOwnsAssetAsync = no, PlayerOwnsBundle = no,
	PromptPurchase = noop, PromptGamePassPurchase = noop, PromptProductPurchase = noop, PromptPremiumPurchase = noop,
	PromptBundlePurchase = noop, PromptSubscriptionPurchase = noop,
	GetProductInfo = function(_, id) return { Name = "", Description = "", PriceInRobux = 0, AssetId = id, IsForSale = false, IconImageAssetId = 0 } end,
	PromptPurchaseFinished = luaSignal(), PromptGamePassPurchaseFinished = luaSignal(), PromptProductPurchaseFinished = luaSignal(),
}
luaServices.BadgeService = {
	AwardBadge = no, UserHasBadge = no, UserHasBadgeAsync = no, IsLegal = function() return true end, IsDisabled = no,
	GetBadgeInfoAsync = function(_, id) return { Name = "", Description = "", IsEnabled = false, IconImageId = 0 } end,
}
-- InsertService is the host's: LoadAsset gives catalog items from the asset
-- store, downloading the ones it lacks (gameserver/roblox-fetch.mjs).
luaServices.TeleportService = {
	Teleport = function(_, placeId) report("warn", "TeleportService: teleporting to " .. tostring(placeId) .. " is not available on this server") end,
	TeleportToPlaceInstance = function() report("warn", "TeleportService: not available on this server") end,
	TeleportAsync = function() error("TeleportService: not available on this server", 2) end,
	TeleportToPrivateServer = noop, TeleportPartyAsync = noop, SetTeleportGui = noop,
	GetLocalPlayerTeleportData = function() return nil end, LocalPlayerArrivedFromTeleport = luaSignal(),
	TeleportInitFailed = luaSignal(),
}

-- Base64 (EncodingService) on buffers: lookup tables over buffers (a
-- bit-string version took most of NepGame's 28 s animation-archive load).
local B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
local B64_ENC, B64_DEC = {}, {}
for i = 1, 64 do B64_ENC[i - 1] = string.byte(B64, i); B64_DEC[string.byte(B64, i)] = i - 1 end
local function base64Encode(s: string): string
	local n = #s
	if n == 0 then return "" end
	local src = buffer.fromstring(s)
	local out = buffer.create(4 * math.ceil(n / 3))
	local o, i = 0, 0
	local rshift, band = bit32.rshift, bit32.band
	while i + 3 <= n do
		local v = buffer.readu8(src, i) * 65536 + buffer.readu8(src, i + 1) * 256 + buffer.readu8(src, i + 2)
		buffer.writeu8(out, o, B64_ENC[rshift(v, 18)])
		buffer.writeu8(out, o + 1, B64_ENC[band(rshift(v, 12), 63)])
		buffer.writeu8(out, o + 2, B64_ENC[band(rshift(v, 6), 63)])
		buffer.writeu8(out, o + 3, B64_ENC[band(v, 63)])
		i += 3; o += 4
	end
	local rest = n - i
	if rest > 0 then
		local v = buffer.readu8(src, i) * 65536 + (rest == 2 and buffer.readu8(src, i + 1) * 256 or 0)
		buffer.writeu8(out, o, B64_ENC[rshift(v, 18)])
		buffer.writeu8(out, o + 1, B64_ENC[band(rshift(v, 12), 63)])
		buffer.writeu8(out, o + 2, rest == 2 and B64_ENC[band(rshift(v, 6), 63)] or 61)
		buffer.writeu8(out, o + 3, 61) -- "="
	end
	return buffer.tostring(out)
end
local function base64Decode(s: string): string
	if s:find("[^%w%+/=]") then s = s:gsub("[^%w%+/=]", "") end
	local n = #s
	while n > 0 and string.byte(s, n) == 61 do n -= 1 end
	if n == 0 then return "" end
	local src = buffer.fromstring(s)
	local out = buffer.create(math.floor(n * 3 / 4))
	local o, i = 0, 0
	local rshift, band = bit32.rshift, bit32.band
	while i + 4 <= n do
		local v = B64_DEC[buffer.readu8(src, i)] * 262144 + B64_DEC[buffer.readu8(src, i + 1)] * 4096
			+ B64_DEC[buffer.readu8(src, i + 2)] * 64 + B64_DEC[buffer.readu8(src, i + 3)]
		buffer.writeu8(out, o, rshift(v, 16))
		buffer.writeu8(out, o + 1, band(rshift(v, 8), 255))
		buffer.writeu8(out, o + 2, band(v, 255))
		i += 4; o += 3
	end
	local rest = n - i
	if rest >= 2 then
		local v = B64_DEC[buffer.readu8(src, i)] * 262144 + B64_DEC[buffer.readu8(src, i + 1)] * 4096
			+ (rest == 3 and B64_DEC[buffer.readu8(src, i + 2)] * 64 or 0)
		buffer.writeu8(out, o, rshift(v, 16))
		if rest == 3 then buffer.writeu8(out, o + 1, band(rshift(v, 8), 255)) end
	end
	return buffer.tostring(out)
end
luaServices.EncodingService = {
	Base64Encode = function(_, b) return buffer.fromstring(base64Encode(buffer.tostring(b))) end,
	Base64Decode = function(_, b) return buffer.fromstring(base64Decode(buffer.tostring(b))) end,
	CompressBuffer = function(_, b, algorithm, level)
		return buffer.fromstring(base64Decode(__rpc({ op = "compress", data = base64Encode(buffer.tostring(b)), algorithm = algorithm and algorithm.Name or "Zstd", level = level })))
	end,
	DecompressBuffer = function(_, b, algorithm)
		return buffer.fromstring(base64Decode(__rpc({ op = "decompress", data = base64Encode(buffer.tostring(b)), algorithm = algorithm and algorithm.Name or "Zstd" })))
	end,
}

-- Pages objects (catalog searches, outfits, places) with no more pages.
local function pages(items)
	local p = { IsFinished = true }
	function p.GetCurrentPage() return items or {} end
	function p.AdvanceToNextPageAsync() p.IsFinished = true end
	return p
end

-- MemoryStoreService: sorted maps, queues and hash maps kept in this
-- server's memory (Roblox shares them between a game's servers; here a
-- place has one server per process, so they are that server's). Items
-- expire after their expiration in seconds, as on Roblox.
do
	local now = os.clock
	local function alive(item) return item and (item.expires == nil or item.expires > now()) end
	local function expiry(seconds) return seconds and seconds > 0 and (now() + seconds) or nil end
	local sortedMaps, queues, hashMaps = {}, {}, {}
	local function compare(a, b)
		-- Roblox orders by sort key (numbers before strings), then by key.
		local sa, sb = a.sortKey, b.sortKey
		if sa ~= sb then
			if sa == nil then return true elseif sb == nil then return false end
			if type(sa) ~= type(sb) then return type(sa) == "number" end
			return sa < sb
		end
		return a.key < b.key
	end
	local function sortedMap(name)
		if sortedMaps[name] then return sortedMaps[name] end
		local items = {}
		local map = { Name = name }
		function map.GetAsync(_, key) local item = items[key]; if alive(item) then return item.value, item.sortKey end return nil end
		function map.SetAsync(_, key, value, expiration, sortKey)
			local isNew = not alive(items[key])
			items[key] = { key = key, value = value, sortKey = sortKey, expires = expiry(expiration) }
			return isNew
		end
		function map.UpdateAsync(_, key, transform, expiration)
			local item = items[key]
			local old, oldSort = nil, nil
			if alive(item) then old, oldSort = item.value, item.sortKey end
			local value, sortKey = transform(old, oldSort)
			if value == nil then return nil end
			items[key] = { key = key, value = value, sortKey = sortKey, expires = expiry(expiration) }
			return value, sortKey
		end
		function map.RemoveAsync(_, key) items[key] = nil end
		function map.GetSizeAsync() local n = 0 for _, item in pairs(items) do if alive(item) then n += 1 end end return n end
		-- direction: Enum.SortDirection.Ascending / Descending; bounds { key, sortKey } exclusive.
		function map.GetRangeAsync(_, direction, count, lower, upper)
			local list = {}
			for _, item in pairs(items) do if alive(item) then table.insert(list, item) end end
			table.sort(list, compare)
			local function above(item, bound) if not bound then return true end return compare({ key = bound.key or "", sortKey = bound.sortKey }, item) end
			local function below(item, bound) if not bound then return true end return compare(item, { key = bound.key or "\255", sortKey = bound.sortKey }) end
			local descending = direction == Enum.SortDirection.Descending or tostring(direction):find("Descending") ~= nil
			local out = {}
			local first, last, step = 1, #list, 1
			if descending then first, last, step = #list, 1, -1 end
			for i = first, last, step do
				local item = list[i]
				if above(item, lower) and below(item, upper) then
					table.insert(out, { key = item.key, value = item.value, sortKey = item.sortKey })
					if #out >= (count or 200) then break end
				end
			end
			return out
		end
		sortedMaps[name] = map
		return map
	end
	local function queue(name, invisibility)
		if queues[name] then return queues[name] end
		local items, nextId, hidden = {}, 0, {}
		local q = { Name = name }
		function q.AddAsync(_, value, expiration, priority)
			nextId += 1
			table.insert(items, { id = nextId, value = value, priority = priority or 0, expires = expiry(expiration) })
			table.sort(items, function(a, b) if a.priority ~= b.priority then return a.priority > b.priority end return a.id < b.id end)
		end
		function q.ReadAsync(_, count, allOrNothing, waitTimeout)
			local values, ids = {}, {}
			for _, item in ipairs(items) do
				if alive(item) and not (hidden[item.id] and hidden[item.id] > now()) then
					table.insert(values, item.value); table.insert(ids, item.id)
					if #values >= (count or 1) then break end
				end
			end
			if allOrNothing and #values < (count or 1) then return {}, "" end
			for _, id in ipairs(ids) do hidden[id] = now() + (invisibility or 30) end
			return values, table.concat(ids, ",")
		end
		function q.RemoveAsync(_, readId)
			local gone = {}
			for id in string.gmatch(tostring(readId or ""), "%d+") do gone[tonumber(id)] = true end
			for i = #items, 1, -1 do if gone[items[i].id] then table.remove(items, i) end end
		end
		function q.GetSizeAsync() local n = 0 for _, item in ipairs(items) do if alive(item) then n += 1 end end return n end
		queues[name] = q
		return q
	end
	local function hashMap(name)
		if hashMaps[name] then return hashMaps[name] end
		local items = {}
		local map = { Name = name }
		function map.GetAsync(_, key) local item = items[key]; if alive(item) then return item.value end return nil end
		function map.SetAsync(_, key, value, expiration) items[key] = { value = value, expires = expiry(expiration) }; return true end
		function map.UpdateAsync(_, key, transform, expiration)
			local item = items[key]
			local value = transform(alive(item) and item.value or nil)
			if value == nil then return nil end
			items[key] = { value = value, expires = expiry(expiration) }
			return value
		end
		function map.RemoveAsync(_, key) items[key] = nil end
		function map.ListItemsAsync(_, count)
			local list = {}
			for key, item in pairs(items) do if alive(item) then table.insert(list, { key = key, value = item.value }) end end
			return pages(list)
		end
		hashMaps[name] = map
		return map
	end
	luaServices.MemoryStoreService = {
		GetSortedMap = function(_, name) return sortedMap(tostring(name)) end,
		GetQueue = function(_, name, invisibilityTimeout) return queue(tostring(name), invisibilityTimeout) end,
		GetHashMap = function(_, name) return hashMap(tostring(name)) end,
		GetUsageAsync = function() return 0 end,
	}
end
local function itemDetails(id, itemType)
	local info = __rpc({ op = "assetInfo", id = id }) or {}
	return { Id = id, Name = info.name or ("Item " .. tostring(id)), ItemType = itemType and itemType.Name or "Asset", AssetType = info.assetType or "",
		Description = "", CreatorName = "Roblox", CreatorType = "User", CreatorTargetId = 1, CreatorHasVerifiedBadge = true, Price = 0,
		IsPurchasable = false, IsOffSale = true, Owned = false, FavoriteCount = 0, BundledItems = {} }
end
luaServices.AvatarEditorService = {
	GetItemDetails = function(_, id, itemType) return itemDetails(id, itemType) end,
	GetItemDetailsAsync = function(_, id, itemType) return itemDetails(id, itemType) end,
	GetBatchItemDetails = function(_, ids, itemType) local out = {} for i, id in ipairs(ids) do out[i] = itemDetails(id, itemType) end return out end,
	GetBatchItemDetailsAsync = function(_, ids, itemType) local out = {} for i, id in ipairs(ids) do out[i] = itemDetails(id, itemType) end return out end,
	SearchCatalog = function() return pages({}) end, SearchCatalogAsync = function() return pages({}) end,
	GetOutfits = function() return pages({}) end, GetOutfitsAsync = function() return pages({}) end,
	GetInventory = function() return pages({}) end, GetInventoryAsync = function() return pages({}) end,
	GetFavorite = no, GetFavoriteAsync = no,
	GetRecommendedAssets = function() return {} end, GetRecommendedBundles = function() return {} end,
	GetBundlesByAssetIdAsync = function() return {} end,
	GetOutfitDetails = function() return {} end, GetOutfitDetailsAsync = function() return {} end,
	GetAvatarRules = function() return {} end, GetAvatarRulesAsync = function() return {} end,
	GetAccessoryType = function(_, assetType)
		local name = type(assetType) == "table" and assetType.Name or tostring(assetType)
		local map = { HatAccessory = "Hat", HairAccessory = "Hair", FaceAccessory = "Face", NeckAccessory = "Neck", ShoulderAccessory = "Shoulder",
			FrontAccessory = "Front", BackAccessory = "Back", WaistAccessory = "Waist", TShirtAccessory = "TShirt", ShirtAccessory = "Shirt",
			PantsAccessory = "Pants", JacketAccessory = "Jacket", SweaterAccessory = "Sweater", ShortsAccessory = "Shorts",
			LeftShoeAccessory = "LeftShoe", RightShoeAccessory = "RightShoe", DressSkirtAccessory = "DressSkirt" }
		return Enum.AccessoryType[map[name] or "Unknown"]
	end,
	CheckApplyDefaultClothing = function(_, description) return description end,
	ConformToAvatarRules = function(_, description) return description end,
	PromptAllowInventoryReadAccess = noop, PromptSaveAvatar = noop, PromptCreateOutfit = noop, PromptUpdateOutfit = noop,
	PromptDeleteOutfit = noop, PromptRenameOutfit = noop, PromptSetFavorite = noop,
	PromptAllowInventoryReadAccessCompleted = luaSignal(), PromptSaveAvatarCompleted = luaSignal(), PromptCreateOutfitCompleted = luaSignal(),
	PromptUpdateOutfitCompleted = luaSignal(), PromptDeleteOutfitCompleted = luaSignal(), PromptRenameOutfitCompleted = luaSignal(),
	PromptSetFavoriteCompleted = luaSignal(),
}

-- EditableImage (AssetService:CreateEditableImage): pixels in a buffer, RGBA.
local function editableImage(size)
	size = size or v2(512, 512)
	local w, h = math.floor(size.X), math.floor(size.Y)
	local pixels = buffer.create(w * h * 4)
	local image = { Size = v2(w, h), ClassName = "EditableImage", Name = "EditableImage" }
	local function put(x, y, r, g, b, a)
		if x < 0 or y < 0 or x >= w or y >= h then return end
		local i = (y * w + x) * 4
		buffer.writeu8(pixels, i, r); buffer.writeu8(pixels, i + 1, g); buffer.writeu8(pixels, i + 2, b); buffer.writeu8(pixels, i + 3, a)
	end
	local function rgba(color, transparency)
		return math.floor(color.R * 255 + 0.5), math.floor(color.G * 255 + 0.5), math.floor(color.B * 255 + 0.5), math.floor((1 - (transparency or 0)) * 255 + 0.5)
	end
	function image.ReadPixelsBuffer(_, position, region)
		local x0, y0, rw, rh = math.floor(position.X), math.floor(position.Y), math.floor(region.X), math.floor(region.Y)
		local out = buffer.create(rw * rh * 4)
		for y = 0, rh - 1 do buffer.copy(out, y * rw * 4, pixels, ((y0 + y) * w + x0) * 4, rw * 4) end
		return out
	end
	function image.WritePixelsBuffer(_, position, region, data)
		local x0, y0, rw, rh = math.floor(position.X), math.floor(position.Y), math.floor(region.X), math.floor(region.Y)
		for y = 0, rh - 1 do buffer.copy(pixels, ((y0 + y) * w + x0) * 4, data, y * rw * 4, rw * 4) end
	end
	function image.ReadPixels(_, position, region)
		local data = image:ReadPixelsBuffer(position, region)
		local out = {}
		for i = 0, buffer.len(data) - 1 do out[i + 1] = buffer.readu8(data, i) / 255 end
		return out
	end
	function image.WritePixels(_, position, region, values)
		local data = buffer.create(#values)
		for i, v in ipairs(values) do buffer.writeu8(data, i - 1, math.clamp(math.floor(v * 255 + 0.5), 0, 255)) end
		image:WritePixelsBuffer(position, region, data)
	end
	function image.DrawRectangle(_, position, region, color, transparency)
		local r, g, b, a = rgba(color, transparency)
		for y = math.floor(position.Y), math.floor(position.Y + region.Y) - 1 do
			for x = math.floor(position.X), math.floor(position.X + region.X) - 1 do put(x, y, r, g, b, a) end
		end
	end
	function image.DrawCircle(_, center, radius, color, transparency)
		local r, g, b, a = rgba(color, transparency)
		for y = math.floor(center.Y - radius), math.ceil(center.Y + radius) do
			for x = math.floor(center.X - radius), math.ceil(center.X + radius) do
				if (x - center.X) ^ 2 + (y - center.Y) ^ 2 <= radius * radius then put(x, y, r, g, b, a) end
			end
		end
	end
	function image.DrawLine(_, p0, p1, color, transparency)
		local r, g, b, a = rgba(color, transparency)
		local steps = math.max(math.abs(p1.X - p0.X), math.abs(p1.Y - p0.Y), 1)
		for i = 0, steps do
			local t = i / steps
			put(math.floor(p0.X + (p1.X - p0.X) * t + 0.5), math.floor(p0.Y + (p1.Y - p0.Y) * t + 0.5), r, g, b, a)
		end
	end
	function image.DrawImage() end
	function image.DrawImageTransformed() end
	function image.DrawImageProjected() end
	function image.Resize(_, newSize) image.Size = newSize end
	function image.Crop() end
	function image.Rotate() end
	function image.Copy() return editableImage(image.Size) end
	function image.Destroy() end
	return image
end
luaServices.AssetService = {
	CreateEditableImage = function(_, options) return editableImage(options and options.Size) end,
	CreateEditableImageAsync = function(_, _content, options) return editableImage(options and options.Size) end,
	CreateEditableMesh = function() return { ClassName = "EditableMesh", Destroy = noop, GetVertices = function() return {} end, GetFaces = function() return {} end } end,
	CreateEditableMeshAsync = function() return { ClassName = "EditableMesh", Destroy = noop, GetVertices = function() return {} end, GetFaces = function() return {} end } end,
	GetBundleDetailsAsync = function(_, id) return { Id = id, Name = "Bundle " .. tostring(id), Description = "", BundleType = "BodyParts", Items = {} } end,
	GetGamePlacesAsync = function() return pages({}) end,
	GetAssetIdsForPackage = function() return {} end,
	GetCreatorAssetID = function() return 0 end,
	SavePlaceAsync = function() error("SavePlaceAsync is not available on this server", 2) end,
	CreatePlaceAsync = function() error("CreatePlaceAsync is not available on this server", 2) end,
	SearchAudio = function() return pages({}) end,
}
luaServices.PointsService = { AwardPoints = noop, GetGamePointBalance = function() return 0 end, GetAwardablePoints = function() return 0 end }
local function filtered(text)
	return {
		GetNonChatStringForBroadcastAsync = function() return text end,
		GetNonChatStringForUserAsync = function() return text end,
		GetChatForUserAsync = function() return text end,
	}
end
luaServices.TextService = { FilterStringAsync = function(_, text) return filtered(text) end }
luaServices.Chat = {
	FilterStringForBroadcast = function(_, text) return text end,
	FilterStringAsync = function(_, text) return text end,
	Chat = noop, RegisterChatCallback = noop, CanUserChatAsync = function() return true end,
	CanUsersChatAsync = function() return true end, Chatted = luaSignal(),
}

function localMethods.GetService(self, name)
	if luaServices[name] then return luaServices[name] end
	return __rpc({ op = "call", id = self.__id, method = "GetService", args = { name }, n = 1 })
end
localMethods.getService, localMethods.service = localMethods.GetService, localMethods.GetService
function localMethods.FindService(self, name)
	if luaServices[name] then return luaServices[name] end
	return __rpc({ op = "call", id = self.__id, method = "FindService", args = { name }, n = 1 })
end

---------------------------------------------------------------------------
-- require(): a ModuleScript runs once per server and every caller gets the
-- value it returned, as in Roblox. require(<asset id>) loads that asset's
-- MainModule from the asset store (the game server imports it).
local moduleCache = {} -- instance id -> { state = "loading" | "done" | "error", value, thread }
local env -- set below
function requireModule(target)
	if type(target) == "number" then
		target = __rpc({ op = "moduleAsset", assetId = target })
	end
	if getmetatable(target) ~= IM then error("Attempted to call require with invalid argument(s).", 2) end
	local id = target.__id
	local entry = moduleCache[id]
	if entry then
		if entry.state == "loading" then
			if entry.thread == coroutine.running() then error("Requested module was required recursively", 2) end
			while entry.state == "loading" do wait() end
		end
		if entry.state == "error" then error("Requested module experienced an error while loading", 2) end
		return entry.value
	end
	local info = __rpc({ op = "module", id = id })
	entry = { state = "loading", thread = coroutine.running() }
	moduleCache[id] = entry
	local fn, err = __host_compile(info.source or "", "=" .. info.name)
	if not fn then
		entry.state = "error"
		report("error", err)
		error("Requested module experienced an error while loading", 2)
	end
	setfenv(fn, setmetatable({ script = target }, { __index = env }))
	local results = table.pack(pcall(fn))
	if not results[1] then
		entry.state = "error"
		report("error", tostring(results[2]))
		error("Requested module experienced an error while loading", 2)
	end
	if results.n ~= 2 then
		entry.state = "error"
		error("Module code did not return exactly one value", 2)
	end
	entry.state, entry.value = "done", results[2]
	return entry.value
end

---------------------------------------------------------------------------
-- Globals

local game = proxy(0)
local workspace = __rpc({ op = "call", id = 0, method = "GetService", args = { "Workspace" }, n = 1 })

local function toText(...)
	local parts = table.pack(...)
	for i = 1, parts.n do parts[i] = tostring(parts[i]) end
	return table.concat(parts, " ", 1, parts.n)
end

env = {
	shared = {},
	game = game, Game = game, workspace = workspace, Workspace = workspace,
	Instance = Instance, Vector3 = Vector3, CFrame = CFrame, Color3 = Color3, BrickColor = BrickColor,
	UDim = UDim, UDim2 = UDim2, RaycastParams = RaycastParams, OverlapParams = OverlapParams, TweenInfo = TweenInfo,
	Vector2 = Vector2, Vector2int16 = Vector2int16, Vector3int16 = Vector3int16, NumberRange = NumberRange,
	NumberSequence = NumberSequence, NumberSequenceKeypoint = NumberSequenceKeypoint, ColorSequence = ColorSequence,
	ColorSequenceKeypoint = ColorSequenceKeypoint, Rect = Rect, Ray = Ray, Region3 = Region3, Region3int16 = Region3int16,
	Random = Random, Font = Font, DateTime = DateTime, PhysicalProperties = PhysicalProperties, Faces = Faces, Axes = Axes,
	require = requireModule,
	version = function() return "0.748.0.7481526" end,
	settings = function() return { Physics = {}, Rendering = {}, Network = {} } end,
	UserSettings = function() return { GetService = function() return {} end } end,
	stats = function() return { GetTotalMemoryUsageMb = function() return 0 end } end,
	wait = wait, Wait = wait, delay = delay, Delay = delay, spawn = spawnFn, Spawn = spawnFn,
	tick = function() return os.time() + (now - math.floor(now)) end,
	time = function() return now - started end,
	elapsedTime = function() return now - started end,
	print = function(...) report("print", toText(...)) end,
	warn = function(...) report("warn", toText(...)) end,
	task = { wait = wait, spawn = function(fn, ...)
		if type(fn) == "thread" then
			if coroutine.status(fn) == "dead" then error("cannot resume dead coroutine", 2) end -- the caller's error, as on Roblox
			return resume(fn, ...)
		end
		local thread = newThread(fn); resume(thread, ...); return thread
	end, delay = delay, defer = spawnFn, cancel = function(thread)
		for i = #waiting, 1, -1 do if waiting[i].thread == thread then table.remove(waiting, i) end end
		pcall(coroutine.close, thread)
	end, synchronize = function() end, desynchronize = function() end },
	Enum = Enum,
	typeof = function(v)
		local mt = getmetatable(v)
		if mt == IM then return "Instance" end
		if mt == BC then return "BrickColor" end
		if mt == Signal or mt == LuaSignal then return "RBXScriptSignal" end
		if v == Enum then return "Enums" end
		return TYPEOF[mt] or typeof(v)
	end,
	-- Roblox's own types (an Instance, a Vector3, an EnumItem, a signal) are userdata there, tables here: a game's
	-- deep copy that recurses into every "table" went round an EnumItem's EnumType for ever (OHIO's _G.deepCopy).
	type = function(v)
		local t = type(v)
		if t ~= "table" then return t end
		local mt = getmetatable(v)
		if mt ~= nil and (mt == IM or mt == BC or mt == Signal or mt == LuaSignal or mt == EI or mt == ET or TYPEOF[mt] or v == Enum) then return "userdata" end
		return t
	end,
}
setmetatable(env, { __index = _G })

-- Node -> host messages --------------------------------------------------------
function __dispatch(line)
	local kind, body = line:sub(1, 1), line:sub(2)
	if kind == "S" then
		local message = json.decode(body)
		-- Queued scripts that left the game before their turn (a tool in the
		-- Backpack of a player who already left) don't start, as in Roblox.
		if not __rpc({ op = "alive", id = message.id }) then return end
		local fn, err = __host_compile(message.source, "=" .. message.name)
		if not fn then
			report("error", err)
			return
		end
		-- Each script keeps its own globals, as in Roblox (only _G and shared
		-- are shared). Writing through to env made every Regeneration script
		-- share one `model` and `backup`, so they all cloned the same model.
		local scriptEnv = setmetatable({ script = proxy(message.id) }, { __index = env })
		setfenv(fn, scriptEnv)
		local previous = scriptRuns[message.id]
		if previous then previous.stopped = true end
		local run = { id = message.id, name = message.name }
		scriptRuns[message.id] = run
		table.insert(waiting, { thread = newThread(fn, run), at = now, since = now, args = table.pack() })
	elseif kind == "K" then
		-- The script left the game (or Workspace / ServerScriptService): stop it.
		stopScript(json.decode(body).id)
	elseif kind == "I" then
		-- Node asks for a callback property to run (OnServerInvoke, OnInvoke).
		local message = json.decode(body)
		local fn = callbacks[message.id] and callbacks[message.id][message.k]
		spawnFn(function()
			if not fn then
				__rpc({ op = "invokeResult", token = message.token, ok = false, error = message.k .. " is not set" })
				return
			end
			local args = unmarshal(message.args or {})
			local results = table.pack(pcall(fn, table.unpack(args, 1, message.n or #args)))
			if results[1] then
				local values = {}
				for i = 2, results.n do values[i - 1] = marshal(results[i]) end
				__rpc({ op = "invokeResult", token = message.token, ok = true, values = values })
			else
				report("error", tostring(results[2]))
				__rpc({ op = "invokeResult", token = message.token, ok = false, error = tostring(results[2]) })
			end
		end)
	elseif kind == "B" then
		-- Barrier: answered after the scripts queued before it have run (they
		-- are earlier in the waiting list), plus one more step.
		local message = json.decode(body)
		spawnFn(function()
			wait()
			__rpc({ op = "barrier", token = message.token })
		end)
	elseif kind == "X" then
		-- The server is shutting down: game:BindToClose handlers run, each in
		-- its own thread; the server is told when all have returned.
		local message = json.decode(body)
		local left = #closeHandlers
		local function finished()
			left -= 1
			if left <= 0 then __rpc({ op = "barrier", token = message.token }) end
		end
		if left == 0 then spawnFn(function() __rpc({ op = "barrier", token = message.token }) end) end
		local okReason, reason = pcall(function() return Enum.CloseReason.DeveloperShutdown end)
		if not okReason then reason = nil end
		for _, fn in ipairs(closeHandlers) do
			spawnFn(function()
				local ok, err = pcall(fn, reason)
				if not ok then report("error", "BindToClose: " .. tostring(err)) end
				finished()
			end)
		end
	elseif kind == "V" then
		local message = json.decode(body)
		invokeResults[message.token] = message
	elseif kind == "F" then
		local message = json.decode(body)
		local fn = connections[message.c]
		local owner = connectionOwner[message.c]
		if fn and not (owner and owner.stopped) then
			local args = unmarshal(message.args or {})
			-- (a call still waiting to run when its connection is disconnected is dropped, as Roblox's deferred events are: GOATED's
			-- StopAnimationControl disconnects on the first ConfirmDestruction, and the other players' copies, already queued, each
			-- destroyed the animation again 5 s later: "attempt to index nil with 'Destroy'")
			local c = message.c
			local call = function(...)
				if connections[c] == nil then return end
				return fn(...)
			end
			table.insert(waiting, { thread = newThread(call, owner), at = now, since = now, args = table.pack(table.unpack(args, 1, message.n or #args)) })
		end
	end
end
