use super::*;
use std::sync::Arc;

const PLACE: &str = r#"<roblox version="4">
<Item class="Workspace" referent="W"><Properties><string name="Name">Workspace</string></Properties>
  <Item class="Model" referent="M"><Properties><string name="Name">Car</string><Ref name="PrimaryPart">P2</Ref></Properties>
    <Item class="Part" referent="P1"><Properties><string name="Name">Body</string><bool name="Anchored">true</bool>
      <Vector3 name="size"><X>4</X><Y>1</Y><Z>2</Z></Vector3></Properties></Item>
    <Item class="Part" referent="P2"><Properties><string name="Name">Wheel</string></Properties>
      <Item class="Weld" referent="J"><Properties><Ref name="Part0">P1</Ref><Ref name="Part1">P2</Ref></Properties></Item>
    </Item>
  </Item>
</Item>
<Item class="Lighting" referent="L"><Properties><string name="Name">Lighting</string><float name="Brightness">2</float></Properties></Item>
</roblox>"#;

fn model() -> DataModel {
    let place = rbx_place::read_bytes(PLACE.as_bytes(), &rbx_place::ReadOptions::default()).unwrap();
    DataModel::new(Arc::new(place))
}

fn named(m: &DataModel, path: &[&str]) -> NodeId {
    let mut n = NodeId::ROOT;
    for p in path {
        n = m.find_first_child(n, p, false).unwrap_or_else(|| panic!("no {p}"));
    }
    n
}

#[test]
fn reads_the_place() {
    let m = model();
    let ws = m.service("Workspace").unwrap();
    assert_eq!(m.class_name(ws), "Workspace");
    let car = named(&m, &["Workspace", "Car"]);
    assert_eq!(m.full_name(car), "Workspace.Car");
    let wheel = named(&m, &["Workspace", "Car", "Wheel"]);
    assert_eq!(m.get(car, sym("PrimaryPart")), Some(Value::Ref(wheel)));
    assert_eq!(m.get(named(&m, &["Lighting"]), sym("Brightness")), Some(Value::Number(2.0)));
    assert_eq!(m.nodes_with_state(), 0, "reading makes no state");
    let names: Vec<&str> = m.props(named(&m, &["Workspace", "Car", "Body"])).iter().map(|(k, _)| k.as_str()).collect();
    assert_eq!(names, ["ClassName", "Name", "Anchored", "size"]);
}

#[test]
fn copy_on_write() {
    let mut m = model();
    let body = named(&m, &["Workspace", "Car", "Body"]);
    m.start_recording();
    let s = m.subscribe();
    m.set(body, sym("Anchored"), Value::Bool(false));
    m.set(body, sym("Color"), Value::Color3([1.0, 0.0, 0.0]));
    assert_eq!(m.nodes_with_state(), 1);
    let props: Vec<(&str, Value)> = m.props(body).into_iter().map(|(k, v)| (k.as_str(), v)).collect();
    assert_eq!(props[2], ("Anchored", Value::Bool(false)), "a place property keeps its place");
    assert_eq!(props.last().unwrap().0, "Color");
    assert_eq!(m.changed_keys(body), [sym("Anchored"), sym("Color")]);
    assert_eq!(m.take_changes(s).len(), 2);
    assert!(m.take_changes(s).is_empty());
}

#[test]
fn tree_operations() {
    let mut m = model();
    m.start_recording();
    m.keep_events(true);
    let s = m.subscribe();
    let ws = named(&m, &["Workspace"]);
    let car = named(&m, &["Workspace", "Car"]);
    let copy = m.clone_node(car);
    assert_eq!(m.parent(copy), None);
    m.set_parent(copy, Some(ws)).unwrap();
    let kids = m.child_list(ws);
    assert_eq!(kids, vec![car, copy]);
    // References inside the copy point into the copy.
    let wheel_copy = m.find_first_child(copy, "Wheel", false).unwrap();
    assert_eq!(m.get(copy, sym("PrimaryPart")), Some(Value::Ref(wheel_copy)));
    let weld_copy = m.find_first_child_of_class(wheel_copy, "Weld").unwrap();
    assert_eq!(m.get(weld_copy, sym("Part1")), Some(Value::Ref(wheel_copy)));
    // The original is unchanged.
    let wheel = named(&m, &["Workspace", "Car", "Wheel"]);
    assert_eq!(m.get(car, sym("PrimaryPart")), Some(Value::Ref(wheel)));
    assert!(m.set_parent(car, Some(wheel)).is_err(), "not under its own descendant");
    m.destroy(copy);
    assert_eq!(m.child_list(ws), vec![car]);
    assert!(m.set_parent(copy, Some(ws)).is_err(), "a destroyed instance's Parent is locked");
    let changes = m.take_changes(s);
    assert!(matches!(changes[0], Change::Parent { to: Some(_), .. }));
    let events: Vec<&str> = m.take_events().iter().map(|e| e.name).collect();
    assert!(events.contains(&"ChildAdded") && events.contains(&"Destroying"));
}

#[test]
fn new_instances_and_attributes() {
    let mut m = model();
    m.start_recording();
    let p = m.new_instance("Part");
    assert_eq!(m.name(p).to_string_lossy(), "Part");
    assert_eq!(m.get(p, sym("size")), Some(Value::Vector3([4.0, 1.2, 2.0])));
    m.set_attribute(p, "Speed", Some(Attribute::Number(5.0)));
    assert_eq!(m.attribute(p, "Speed"), Some(Attribute::Number(5.0)));
    m.set_attribute(p, "Speed", None);
    assert!(m.attributes(p).is_empty());
}
