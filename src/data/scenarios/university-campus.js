// The teaching hall uses the service coordinates in setupSmallBeamlineFacility.
// Its eastern bays stay empty so a player can lengthen the machine in place.
export function universityCampus() {
  const floors = [], zones = [], walls = [], doors = [], windows = [], placeables = [];
  function tile(col, row, type, variant = 0, zone) {
    floors.push({ col, row, type, variant });
    if (zone) zones.push({ col, row, type: zone });
  }
  function wall(col, row, edge, type, inside, outside, variant = 0) {
    const facePaint = inside ? { inside, outside } : undefined;
    walls.push({ col, row, edge, type, variant, facePaint });
  }
  function door(col, row, edge, type) {
    doors.push({ col, row, edge, type, variant: 0 });
  }
  function windowAt(col, row, edge, type) {
    windows.push({ col, row, edge, type, variant: 0 });
  }
  // Coordinates within a tile are quarters, measured from its NW corner.
  // applyScenario resolves the catalogue kind and rotates each footprint.
  function put(type, col, row, subCol = 0, subRow = 0, dir = 0, variant = 0) {
    placeables.push({ id: 'campus_' + (placeables.length + 1), type, col, row, subCol, subRow, dir, variant });
  }

  // Two research bays and a service shop behind the machine. Keep the
  // transformer aisle at the west end clear of furniture and wall fixtures.
  for (let x = -8; x <= 9; x++) {
    for (let y = -3; y <= -2; y++) {
      if (x === -8 || x > 7) tile(x, y, 'concrete', 1);
      else if (x < -1) tile(x, y, 'labFloor', 1, 'rfLab');
      else if (x < 2) tile(x, y, 'concrete', 2, 'maintenance');
      else tile(x, y, 'resilientFloor', 3, 'vacuumLab');
    }
    for (let y = -1; y <= 1; y++) tile(x, y, 'concrete', y === 0 ? 1 : 0);
    tile(x, 2, 'terrazzoFloor', 2);
    tile(x, 3, 'hallway', 2);
    wall(x, -3, 'n', 'structuralWall', 'utilityGray', 'exteriorMetal');
    if (x >= -7 && x <= 8) {
      wall(x, -1, 'n', 'structuralWall', 'cleanWhite', 'labBlue');
      wall(x, 1, 's', 'structuralWall', 'cleanWhite', 'controlTeal');
    }
  }
  for (const y of [-1, 1]) {
    wall(-7, y, 'w', 'structuralWall');
    wall(8, y, 'e', 'structuralWall');
  }
  for (const x of [-2, 5]) door(x, 1, 's', 'labDoor');
  for (const x of [-6, 6]) door(x, -1, 'n', 'labDoor');
  for (const x of [-6, -5, 0, 1, 4, 5, 6]) windowAt(x, -3, 'n', 'industrialSash');
  for (const x of [-6, -5, 0, 1, 2, 6, 7]) windowAt(x, 1, 's', 'leadedObservation');

  // Room frontage along the gallery. Glass at the central lobby gives
  // visitors a sightline from the front walk through to the teaching hall.
  const rooms = [
    [-8, -4, 'controlRoom', 'carpetFloor', 1, 'controlTeal', -5],
    [-3,  0, 'reception', 'terrazzoFloor', 1, 'creamBeige', null],
    [ 1,  4, 'cafeteria', 'hardwoodFloor', 4, 'warmOchre', 3],
    [ 5,  9, 'officeSpace', 'carpetFloor', 6, 'mintGreen', 7],
  ];
  for (const [left, right, zone, finish, variant, paint, entry] of rooms) {
    for (let x = left; x <= right; x++) {
      for (let y = 4; y <= 6; y++) tile(x, y, finish, variant, zone);
      wall(x, 6, 's', 'structuralWall', paint, undefined, 3);
      if (entry !== null) {
        wall(x, 4, 'n', 'officeWall', paint, 'creamBeige');
        if (x === entry) door(x, 4, 'n', 'officeDoor');
        else if (x > left && x < right && x !== -7) windowAt(x, 4, 'n', 'officeWindow');
      }
      if (x === -1) door(x, 6, 's', 'glassDoor');
      else if (x > left && x < right) windowAt(x, 6, 's', 'pictureWindow');
    }
    if (left !== -8) {
      wall(left, 4, 'w', 'officeWall', paint, 'creamBeige');
      wall(left, 5, 'w', 'glassWall');
      wall(left, 6, 'w', 'officeWall', paint, 'creamBeige');
    }
  }
  for (let y = -3; y <= 6; y++) {
    for (const [x, edge] of [[-8, 'w'], [9, 'e']]) {
      wall(x, y, edge, 'structuralWall', 'cleanWhite', undefined, 3);
      if (y === 3) door(x, y, edge, 'fireDoor');
      if (y === 5 || y === -2) windowAt(x, y, edge, 'casementWindow');
    }
  }

  // Chairs are two subtiles behind the front of a desk. The working
  // position between the chair and desk belongs to the staff station.
  put('operatorConsole', -6, 5, 1, 1, 1);
  put('operatorChair', -5, 5, 0, 2, 3);
  put('monitorBank', -7, 4, 0, 1, 2);
  put('operatorChair', -7, 5, 2, 0);
  put('daqRack', -4, 5, 1, 1, 2);
  put('floorLamp', -8, 6, 1, 2);
  put('labBench', -6, -3, 0, 1);
  put('rfTestRack', -7, -2, 1, 1, 2);
  put('coaxCableRack', -5, -3, 0, 1);
  put('waveguideWorkstand', -4, -2, 0, 2);
  put('toolChest', 0, -2, 0, 2);
  put('partsShelf', 1, -3);
  put('lockerBank', -1, -3, 0, 0, 2);
  put('labBench', 3, -3, 0, 1, 0, 2);
  put('testChamber', 5, -3);
  put('pumpCart', 7, -2, 0, 1);
  put('vacuumAssemblyBench', 6, -3);
  put('utilityShelving', 1, -2, 0, 3);

  // Lobby display, check-in desk and a small reading area beside the garden.
  put('receptionDesk', -3, 4, 1, 2);
  put('officeChair', -3, 5, 2, 1);
  put('beamlineDisplayCase', 0, 4, 3, 0, 3);
  put('brochureRack', 0, 4, 3, 3);
  put('areaRug', -3, 6, 2, 0);
  put('couch', -3, 6, 1, 0, 1);
  put('coffeeTable', -3, 6, 3, 1);
  put('visitorArmchair', -2, 6, 2, 1, 3);
  put('floorPlant', 0, 6, 3, 2);
  put('waitingBench', 0, 5, 3, 1, 3);
  put('umbrellaStand', -2, 6, 3, 3);
  put('runnerRug', -1, 6, 0, 1);

  // Two four-seat café tables, a continuous counter and a drinks corner.
  for (const y of [5, 6]) {
    put('diningTable', 2, y);
    put('cafeteriaChair', 2, y, 0, 3);
    put('cafeteriaChair', 2, y - 1, 1, 2, 2);
    put('cafeteriaChair', 1, y, 2, 0, 1);
    put('cafeteriaChair', 2, y, 3, 1, 3);
  }
  put('vendingMachine', 1, 4, 0, 0, 2);
  put('waterCooler', 1, 4, 1, 0, 2);
  put('cafeteriaRefrigerator', 4, 4, 2, 0, 3);
  put('sinkCounter', 4, 4, 2, 2, 3);
  put('servingCounter', 4, 5, 2, 0, 3);
  put('coffeeStation', 4, 6, 2, 0, 3);
  put('wasteStation', 4, 6, 2, 2, 3);
  put('bulletinBoard', 2, 4, 0, 0, 2);

  // Graduate desks in facing pairs with a shared aisle and resource wall.
  for (const x of [6, 8]) {
    put('workstation', x, 4, 0, 1, 2);
    put('ergonomicChair', x, 5, 1, 0);
    put('desk', x, 6, 0, 1);
    put('officeChair', x, 5, 1, 3, 2);
    put('filingCabinet', x, 6, 3, 2);
  }
  put('bookcaseWide', 5, 4, 0, 1, 1);
  put('bookshelf', 5, 5, 0, 0, 1);
  put('printer', 5, 5, 0, 2);
  put('floorPlant', 5, 6, 0, 2);
  put('pottedPlant', 9, 4, 3, 0);
  put('whiteboard', 9, 4, 3, 1, 3);
  put('acousticPod', 9, 5, 2, 1, 3);
  put('coffeeMachine', 9, 6, 2, 2);
  put('wastebasket', 9, 6, 3, 2);

  // A few broad pools of task lighting leave the schematic and cable
  // runs readable at dawn without fitting a separate light to each desk.
  for (const x of [-5, 0, 5]) put('highBay', x, 0, 2, 2);
  for (const x of [-6, 4]) put('cleanroomPanel', x, -2, 1, 0);
  for (const x of [-6, 7]) put('ceilingPanel', x, 5, 2, 1);
  put('linearPendant', 2, 5, 0, 1);
  put('recessedDownlight', -1, 5, 2, 0);

  landscape(tile, wall, put);
  return { floors, zones, walls, doors, windows, placeables, placeableNextId: placeables.length + 1 };
}

function landscape(tile, wall, put) {
  // South garden, with paved spurs to the two side exits. Keep the lawn
  // beyond the walks and the utility approach to the west buildable.
  for (let x = -10; x <= 11; x++) {
    for (let y = 7; y <= 10; y++) {
      if (x === -1 || y === 8) tile(x, y, 'brick');
      else if (x >= -3 && x <= 1 && y < 10) tile(x, y, 'cobblestone', 1);
      else tile(x, y, 'groomedGrass', 0);
    }
  }
  for (const x of [-10, 11]) for (let y = 3; y < 7; y++) tile(x, y, 'brick');
  for (const x of [-9, 10]) tile(x, 3, 'brick');
  for (let y = 11; y <= 13; y++) tile(-1, y, 'brick');
  for (const x of [-8, -7, -6, -5, 3, 4, 5, 6, 7, 8]) {
    put('longFlowerBed', x, 7, 0, 1, 0, x < 0 ? 5 : 3);
    wall(x, 10, 's', 'hedge');
  }
  put('fountain', -3, 9, 0, 0);
  put('flagpole', 1, 9, 1, 1);
  put('infoSign', 0, 7, 0, 2, 2);
  for (const x of [-2, 0]) {
    put('flowerBed', x, 7, 1, 0, 0, 1);
    put('bollardLight', x, 9, 1, 1);
    put('longFlowerBed', x, 10, 1, 0, 1, 2);
  }
  for (const x of [-7, -4, 3, 7]) {
    put('parkBench', x, 9, 0, 1);
    put('shrub', x, 9, 3, 0);
  }
  for (const x of [-9, -4, 2, 10]) put('lamppost', x, 7, 1, 2);
  for (const x of [-9, 10]) {
    put('directionSign', x, 4, 1, 1, 2);
    put('picnicTable', x, 5);
    put('trashCan', x, 6, 1, 0);
  }
  // Paved pocket gardens off the side walks. One open side faces the
  // gallery exit so the tables can be reached without walking on a bed.
  for (const x of [-9, 10]) {
    for (let y = 4; y <= 6; y++) tile(x, y, 'cobblestone', 3);
  }
  for (const x of [-11, 12]) {
    for (let y = 3; y <= 7; y++) tile(x, y, 'groomedGrass');
    for (const y of [3, 6]) put('largeFlowerBed', x, y, 0, 0, 0, 4);
    put('parkBench', x, 4, 1, 1, x < 0 ? 1 : 3);
    put('shrub', x, 5, 1, 3);
    put('shrub', x, 5, 3, 2);
  }
  for (const x of [-2, 0]) {
    tile(x, 13, 'cobblestone', 1);
    put('lamppost', x, 13, 1, 1);
    put('shrub', x, 12, 2, 1);
  }
  // Small irregular groves frame the building without covering the linac.
  for (const [x, y, species] of [
    [-12, 2, 'mapleTree'], [-11, 0, 'smallTree'], [-13, 0, 'cedarTree'],
    [-11, 7, 'elmTree'], [-12, 6, 'birchTree'], [-12, 8, 'pineTree'],
    [-10, 10, 'oakTree'], [-8, 10, 'smallTree'], [-7, 10, 'elmTree'],
    [11, 10, 'smallTree'], [12, 7, 'mapleTree'], [13, 6, 'oakTree'],
    [10, -4, 'smallTree'], [10, -2, 'pineTree'], [11, 0, 'elmTree'],
    [13, 2, 'cedarTree'], [13, 1, 'pineTree'], [12, 2, 'birchTree'],
    [-11, 1, 'oakTree'], [-10, -3, 'mapleTree'], [-12, -2, 'birchTree'],
    [-9, 9, 'mapleTree'], [-6, 10, 'birchTree'], [-2, 12, 'smallTree'],
    [0, 12, 'smallTree'], [5, 10, 'mapleTree'], [10, 9, 'oakTree'],
    [12, 5, 'birchTree'], [12, 1, 'mapleTree'], [11, -3, 'cedarTree'],
    [-6, -5, 'cedarTree'], [-4, -6, 'pineTree'], [2, -5, 'birchTree'],
    [5, -6, 'oakTree'], [8, -5, 'cedarTree'],
  ]) put(species, x, y);
}
