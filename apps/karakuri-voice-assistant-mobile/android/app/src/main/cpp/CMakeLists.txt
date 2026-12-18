cmake_minimum_required(VERSION 3.22.1)
project("g2_lc3" LANGUAGES C)

set(LC3_DIR "${CMAKE_CURRENT_SOURCE_DIR}/liblc3")

set(LC3_SOURCES
    "${LC3_DIR}/src/attdet.c"
    "${LC3_DIR}/src/bits.c"
    "${LC3_DIR}/src/bwdet.c"
    "${LC3_DIR}/src/energy.c"
    "${LC3_DIR}/src/lc3.c"
    "${LC3_DIR}/src/ltpf.c"
    "${LC3_DIR}/src/mdct.c"
    "${LC3_DIR}/src/plc.c"
    "${LC3_DIR}/src/sns.c"
    "${LC3_DIR}/src/spec.c"
    "${LC3_DIR}/src/tables.c"
    "${LC3_DIR}/src/tns.c"
)

add_library(
    g2_lc3
    SHARED
    ${LC3_SOURCES}
    g2_lc3_jni.c
)

target_include_directories(
    g2_lc3
    PRIVATE
    "${LC3_DIR}/include"
    "${LC3_DIR}/src"
)

target_compile_options(
    g2_lc3
    PRIVATE
    -O3
    -ffast-math
    -fvisibility=hidden
)

# Ensure 16 KB ELF segment alignment for Android 15+ devices
target_link_options(
    g2_lc3
    PRIVATE
    "-Wl,-z,max-page-size=16384"
)

find_library(MATH_LIB m)
if(MATH_LIB)
    target_link_libraries(g2_lc3 PRIVATE ${MATH_LIB})
endif()
