export const shifts = ['1st Shift', '2nd Shift', '3rd Shift', 'General Shift'];
export const defects = [
  ['bh','B/H'], ['crack','Crack'], ['hardSpots','Hard Spots (Black mark)'],
  ['m5Bh','M5-B/H'], ['m8Bh','M8-B/H'], ['cd','C/D'], ['castingDamage','Casting Damage'],
  ['gaugeNotOk','Gauge Not OK'], ['machiningDm','Machining D/M'], ['uw','U/W'],
  ['os','O/S'], ['us','U/S'], ['td','T/D'], ['rg','R/G'], ['ovality','Ovality'],
  ['flatness','Flatness'], ['wt','W/T'], ['dent','Dent'], ['positionNotOk','Position Not OK'],
  ['settingDamage','Setting Damage'], ['handlingDamage','Handling Damage'], ['powerCutDamage','Damage due to Power Cut'],
];
export const columns = [
  ['submissionId','ID'], ['startTime','Start time'], ['completionTime','Completion time'],
  ['employeeEmail','Email'], ['employeeName','Name'], ['lastModifiedTime','Last modified time'],
  ['inspectorName','Name of insp'], ['shift','Your Shift?'], ['rejectionArea','Area of Rejection'],
  ['productionArea','Which Area of Production?'], ['partName','Part Name'],
  ['producedQuantity','Produced Quantity (Nos.)'],
  ...defects.map(([key, label]) => [key, 'How many ' + label + '?']),
  ['totalRejectionQuantity','Total Rejection Quantity?'],
  ['employeeCode','Employee ID'],
];
export const reportCell = (record, key) => record[key] ?? record.defects?.[key] ??
  (defects.some(([defect]) => defect === key) ? 0 : '');
export const masterLists = [
  ['rejection-areas','Area of Rejection'], ['production-areas','Which Area of Production?'], ['parts','Part Name'],
];
