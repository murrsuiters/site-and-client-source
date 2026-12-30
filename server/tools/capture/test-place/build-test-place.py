#!/usr/bin/env python3
"""Builds PrivateServerTest.rbxlx: a place for stock captures where every
feature prints exact ground truth (lines starting with "[test]").

    python3 tools/capture/test-place/build-test-place.py

Sections (see README.md): server writes on characters, server physics,
tools (2.1), DataModel changes (2.4), API results (2.6), remotes (2.7) and
character lifecycle (2.8).
"""
import os
import xml.dom.minidom
import xml.sax.saxutils as su

HERE = os.path.dirname(os.path.abspath(__file__))
_ref = [0]


def ref():
    _ref[0] += 1
    return f"RBX{_ref[0]:04d}"


def cframe(x, y, z, rot=(1, 0, 0, 0, 1, 0, 0, 0, 1)):
    names = ["R00", "R01", "R02", "R10", "R11", "R12", "R20", "R21", "R22"]
    return f"<X>{x}</X><Y>{y}</Y><Z>{z}</Z>" + "".join(f"<{n}>{v}</{n}>" for n, v in zip(names, rot))


def vec3(x, y, z):
    return f"<X>{x}</X><Y>{y}</Y><Z>{z}</Z>"


def item(cls, props, children=""):
    return f'<Item class="{cls}" referent="{ref()}"><Properties>{props}</Properties>{children}</Item>'


def name(n):
    return f'<string name="Name">{su.escape(n)}</string>'


def source(code):
    return f'<ProtectedString name="Source"><![CDATA[{code}]]></ProtectedString>'


def part(n, pos, size, anchored=True, color=(163, 162, 165), collide=True, children="", cls="Part"):
    argb = 0xFF000000 | (color[0] << 16) | (color[1] << 8) | color[2]
    return item(cls, name(n)
                + f'<bool name="Anchored">{"true" if anchored else "false"}</bool>'
                + f'<bool name="CanCollide">{"true" if collide else "false"}</bool>'
                + f'<CoordinateFrame name="CFrame">{cframe(*pos)}</CoordinateFrame>'
                + f'<Vector3 name="size">{vec3(*size)}</Vector3>'
                + f'<Color3uint8 name="Color3uint8">{argb}</Color3uint8>', children)


MATERIALS = [("Grass", 1280), ("Wood", 512), ("WoodPlanks", 528), ("Brick", 848), ("Concrete", 816), ("Slate", 800),
             ("Metal", 1088), ("DiamondPlate", 1056), ("CorrodedMetal", 1040), ("Sand", 1296), ("Ice", 1536),
             ("Marble", 784), ("Granite", 832), ("Cobblestone", 880), ("Fabric", 1312), ("Pebble", 864)]


def material_row():
    """3.1: one block per material near the spawn, so a capture shows how the
    real server delivers material textures (texture packs)."""
    out = ""
    for i, (mat, value) in enumerate(MATERIALS):
        x = -30 + i * 4
        out += item("Part", name("Material_" + mat)
                    + '<bool name="Anchored">true</bool>'
                    + f'<CoordinateFrame name="CFrame">{cframe(x, 1.5, -14)}</CoordinateFrame>'
                    + f'<Vector3 name="size">{vec3(3, 3, 3)}</Vector3>'
                    + f'<token name="Material">{value}</token>'
                    + '<Color3uint8 name="Color3uint8">4294967295</Color3uint8>')
    return item("Model", name("MaterialTest"), out)


def script(cls, n, code):
    return item(cls, name(n) + '<bool name="Disabled">false</bool>' + source(code))


def lua(file):
    with open(os.path.join(HERE, "scripts", file), encoding="utf-8") as f:
        return f.read()


def build():
    workspace = item("Workspace", name("Workspace"),
        part("Baseplate", (0, -10, 0), (512, 20, 512), color=(91, 154, 76))
        + item("SpawnLocation", name("SpawnLocation") + '<bool name="Anchored">true</bool><bool name="Neutral">true</bool>'
               + f'<CoordinateFrame name="CFrame">{cframe(0, 0.5, 0)}</CoordinateFrame><Vector3 name="size">{vec3(12, 1, 12)}</Vector3>')
        # Server writes on a client-owned character
        + part("VelocityPad", (30, 0.6, 0), (10, 0.2, 10), color=(255, 170, 0),
               children=script("Script", "VelocityPadScript", lua("velocity_pad.server.lua")))
        + part("TeleportPad", (-30, 0.6, 0), (10, 0.2, 10), color=(0, 170, 255),
               children=script("Script", "TeleportPadScript", lua("teleport_pad.server.lua")))
        # Server physics
        + part("Mover", (10, 20, -40), (4, 4, 4), anchored=False, collide=False, color=(255, 0, 255),
               children=script("Script", "MoverScript", lua("mover.server.lua")))
        # 2.8 character lifecycle
        + part("KillPad", (0, 0.6, 30), (10, 0.2, 10), color=(220, 30, 30),
               children=script("Script", "KillPadScript", lua("kill_pad.server.lua")))
        + part("ReloadPad", (0, 0.6, -30), (10, 0.2, 10), color=(30, 200, 60),
               children=script("Script", "ReloadPadScript", lua("reload_pad.server.lua")))
        # 3.1 material textures
        + material_row()
        # 2.4 / 2.6 targets
        + part("TweenTarget", (40, 5, 40), (3, 3, 3), color=(255, 255, 0))
        + part("RaycastFloor", (-40, 2, 40), (10, 1, 10), color=(120, 120, 120))
    )
    tool = item("Tool", name("TestTool") + '<bool name="RequiresHandle">true</bool><bool name="CanBeDropped">false</bool>',
        part("Handle", (0, 5, 0), (1, 4, 1), anchored=False, color=(200, 200, 200))
        + script("Script", "ToolServer", lua("tool.server.lua"))
        + script("LocalScript", "ToolClient", lua("tool.client.lua")))
    place = ('<roblox xmlns:xmime="http://www.w3.org/2005/05/xmlmime" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" '
             'xsi:noNamespaceSchemaLocation="http://www.roblox.com/roblox.xsd" version="4">'
             + workspace
             + item("ReplicatedStorage", name("ReplicatedStorage"))
             + item("ServerScriptService", name("ServerScriptService"),
                    script("Script", "LogRelay", lua("logrelay.server.lua"))
                    + script("Script", "RemoteTest", lua("remotes.server.lua"))
                    + script("Script", "DataModelTest", lua("datamodel.server.lua"))
                    + script("Script", "ApiTest", lua("api.server.lua"))
                    + script("Script", "LifecycleTest", lua("lifecycle.server.lua")))
             + item("StarterPack", name("StarterPack"), tool)
             + item("StarterPlayer", name("StarterPlayer"),
                    item("StarterPlayerScripts", name("StarterPlayerScripts"),
                         script("LocalScript", "LogRelayClient", lua("logrelay.client.lua"))
                         + script("LocalScript", "ClientTest", lua("client.client.lua"))
                         + script("LocalScript", "DataModelWatch", lua("datamodel.client.lua"))
                         + script("LocalScript", "LifecycleWatch", lua("lifecycle.client.lua"))
                         + script("LocalScript", "AutoRun", lua("autorun.client.lua"))))
             + item("Players", name("Players") + '<float name="RespawnTime">3</float>')
             + item("Lighting", name("Lighting"))
             + '</roblox>')
    xml.dom.minidom.parseString(place)  # well-formed check
    out = os.path.join(HERE, "PrivateServerTest.rbxlx")
    with open(out, "w", encoding="utf-8") as f:
        f.write(place)
    print(f"wrote {out} ({len(place)} bytes)")


if __name__ == "__main__":
    build()
