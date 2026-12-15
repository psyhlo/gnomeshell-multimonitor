cmake_minimum_required(VERSION 3.16)
project(mms-qt6-wayland-decoration LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC ON)
set(QT_NO_PRIVATE_MODULE_WARNING ON)

find_package(Qt6 REQUIRED COMPONENTS Core CorePrivate Gui GuiPrivate WaylandClient WaylandClientPrivate)

add_library(mms-autohide MODULE
    mms_autohide_decoration.cpp
)

set_target_properties(mms-autohide PROPERTIES
    OUTPUT_NAME "mms-autohide"
)

target_link_libraries(mms-autohide PRIVATE
    Qt6::Core
    Qt6::CorePrivate
    Qt6::Gui
    Qt6::GuiPrivate
    Qt6::WaylandClient
    Qt6::WaylandClientPrivate
)
