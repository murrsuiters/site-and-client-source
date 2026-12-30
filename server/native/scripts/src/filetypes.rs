//! A property's type as the place file stores it, for properties Roblox's
//! API doesn't list (server-runtime.mjs `CLASS_TYPES` and `FILE_TYPES`).

use rbx_model::DataModel;

/// The Roblox type name of a property of the class in the place file, if the file has one that Luau gets typed.
pub fn file_type(m: &DataModel, class: &str, key: &str) -> Option<&'static str> {
    let place = m.place();
    let c = place.classes().iter().find(|c| c.name() == class)?;
    let column = c.column(key)?;
    let name = column.node_type().name();
    Some(match name {
        "UDim" => "UDim",
        "UDim2" => "UDim2",
        "Ray" => "Ray",
        "Faces" => "Faces",
        "Axes" => "Axes",
        "BrickColor" => "BrickColor",
        "Color3" => "Color3",
        "Color3uint8" => "Color3uint8",
        "Vector2" => "Vector2",
        "Vector3" => "Vector3",
        "Vector2int16" => "Vector2int16",
        "Vector3int16" => "Vector3int16",
        "CFrame" => "CFrame",
        "NumberSequence" => "NumberSequence",
        "ColorSequence" => "ColorSequence",
        "NumberRange" => "NumberRange",
        "Rect2D" => "Rect",
        "PhysicalProperties" => "PhysicalProperties",
        _ => return None,
    })
}
